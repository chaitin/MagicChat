import type { Target, Frame } from '../../hosts/common/protocol.ts'
import { SDKError, type Options, type Event } from './types.ts'
export interface Channel {
  bindMeetingMedia?: (port: import('../meeting-media.ts').RTCMediaPort) => () => void
  beginClose?(): void
  post(frame: Frame): void
  close(): void | Promise<void>
}
export type Host = (target: Target, receive: (frame: Frame) => void) => Promise<Channel>
export async function openChannel(host: Host, target: Target) {
  let counter = 0,
    closed = false
  let closing: Promise<void> | undefined
  let finalReply: { id: number; finish: (frame: Frame) => void } | undefined
  const waiting = new Map<number, (frame: Frame) => void>()
  const listeners = new Set<(event: Event) => void>()
  function block(code: string) {
    closed = true
    for (const [id, finish] of waiting) finish({ t: 'reply', id, error: code })
    listeners.clear()
  }
  let channel: Channel | undefined
  channel = await host(target, (frame) => {
    if (
      finalReply &&
      (frame.t === 'fatal' || (frame.t === 'reply' && frame.id === finalReply.id))
    ) {
      finalReply.finish(frame)
      return
    }
    if (closed) return
    if (frame.t === 'fatal') {
      block(frame.error ?? 'worker_failure')
      if (channel) {
        closing ??= Promise.resolve().then(() => channel!.close())
        void closing.catch(() => {})
      }
    } else if (frame.t === 'reply' && frame.id !== undefined) waiting.get(frame.id)?.(frame)
    else if (frame.t === 'event')
      for (const fn of [...listeners]) {
        try {
          fn({ name: frame.name, data: frame.data } as Event)
        } catch {
          /* isolate subscribers */
        }
      }
  })
  if (closed) {
    closing ??= Promise.resolve().then(() => channel!.close())
    await closing
    throw new SDKError('closed')
  }
  function call<T>(
    op: string,
    args: Record<string, unknown> = {},
    options: Options = {},
  ): Promise<T> {
    if (closed) return Promise.reject(new SDKError('closed'))
    if (options.signal?.aborted) return Promise.reject(new SDKError('cancelled'))
    if (waiting.size >= 2048) return Promise.reject(new SDKError('busy'))
    const id = ++counter
    return new Promise((resolve, reject) => {
      const cancel = () => {
        finish({ t: 'reply', error: 'cancelled' })
        channel!.post({ t: 'cancel', id })
      }
      const finish = (frame: Frame) => {
        waiting.delete(id)
        options.signal?.removeEventListener('abort', cancel)
        frame.error ? reject(new SDKError(frame.error)) : resolve(frame.value as T)
      }
      waiting.set(id, finish)
      options.signal?.addEventListener('abort', cancel, { once: true })
      try {
        channel!.post({ t: 'call', id, op, args })
      } catch {
        finish({ t: 'reply', error: 'closed' })
      }
    })
  }
  return {
    call,
    bindMeetingMedia: (port: import('../meeting-media.ts').RTCMediaPort) => {
      if (closed) throw new SDKError('closed')
      if (!channel!.bindMeetingMedia) throw new SDKError('unsupported_media_host')
      return channel!.bindMeetingMedia(port)
    },
    subscribe(fn: (event: Event) => void) {
      if (closed) throw new SDKError('closed')
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    shutdown(_logout: boolean, finalCommand?: string) {
      if (closing) return closing
      const finalize = !closed && finalCommand
      let beginError: unknown
      // Install the barrier before rejecting public callers. Only the private
      // final-command reply remains deliverable while the channel is closing.
      closing = Promise.resolve()
        .then(async () => {
          if (beginError) throw beginError
          if (!finalize) return
          await new Promise<void>((resolve, reject) => {
            const id = ++counter
            const finish = (frame: Frame) => {
              clearTimeout(timer)
              finalReply = undefined
              frame.error ? reject(new SDKError(frame.error)) : resolve()
            }
            const timer = setTimeout(() => finish({ t: 'reply', error: 'timeout' }), 5000)
            finalReply = { id, finish }
            try {
              channel!.post({ t: 'call', id, op: finalize, args: {} })
            } catch {
              finish({ t: 'reply', error: 'closed' })
            }
          })
        })
        .finally(() => channel!.close())
      block('closed')
      try {
        channel!.beginClose?.()
      } catch (error) {
        beginError = error
      }
      return closing
    },
  }
}
