import type { Target, Frame } from '../../hosts/common/protocol.js'
import type { ClientCommand, Reply } from '../../hosts/common/frames.js'
import { isJsonInput } from './arguments.js'
import { stateProjection } from './state.js'
import { projectMessage, type Message } from '../messages/model.js'
import { SDKError, errorInfo, type Options, type JsonObject, type Event } from './types.js'

export interface Channel {
  bindMeetingMedia?: (port: import('../meeting-media.js').RTCMediaPort) => () => void
  speech?: import('../portable/speech.js').SpeechTransport
  post(frame: Frame): void
  close(): void | Promise<void>
}
export type Host = (target: Target, receive: (frame: Frame) => void) => Promise<Channel>

const reads = new Set([
  'account.me',
  'account.verify',
  'conversations.list',
  'conversations.get',
  'conversations.unread',
  'messages.get',
  'messages.list',
  'messages.pending',
  'messages.search',
  'messages.attachments',
  'messages.locate',
  'messages.reactionUsers',
  'messages.searchCloud',
  'messages.cloudAttachments',
  'users',
  'groups',
  'apps',
  'presence.get',
  'contacts.refresh',
  'apps.get',
  'apps.listOwned',
  'apps.credentials',
  'stickers.list',
  'stickers.get',
  'stickers.refresh',
  'stickers.usage',
  'avatars.get',
  'avatars.usage',
  'stickers.image',
  'avatars.acquire',
  'attachments.get',
  'attachments.preview',
  'typing.get',
  'attachments.states',
  'attachments.usage',
  'attachments.playbackUrl',
  'contacts.list',
  'contacts.summary',
  'topic.get',
  'topic.list',
  'drafts.get',
  'drafts.list',
  'drafts.snapshot',
  'storage.usage',
  'sync',
])

/** 每个实例独有等待表、事件订阅及关闭屏障。 */
export async function openChannel(host: Host, target: Target) {
  const state = stateProjection()
  const lifetime = new AbortController()
  let counter = 0,
    closed = false,
    expired = false
  let closing: Promise<void> | undefined
  let signingOut = false
  const listeners = new Set<(event: Event) => void>()
  const waiting = new Map<number, (reply: Reply) => void>()
  const draftWrites = new Map<number, Promise<unknown>>()
  const drains: Array<() => Promise<void>> = []
  function detach(code: string, keepWrites = false) {
    lifetime.abort()
    for (const [id, finish] of waiting) {
      if (!keepWrites || !draftWrites.has(id)) finish({ t: 'reply', id, error: code })
    }
    listeners.clear()
  }
  function receive(frame: Frame) {
    if (closed) return
    if (frame.t === 'fatal') {
      closed = true
      const observers = [...listeners]
      // 状态观察者读取 manager.current() 时，不应再看到已终止的引擎。
      lifetime.abort()
      state.end('failed')
      // 在清空订阅前通知宿主撤下旧页面。不得把原生异常内容带入业务事件。
      for (const handler of observers) {
        try {
          void Promise.resolve(
            handler({
              name: 'sync.failed',
              data: { scope: 'engine', code: 'worker_failure' },
            }),
          ).catch(() => {})
        } catch {
          /* 仍需通知其他订阅者 */
        }
      }
      detach(frame.error ?? 'worker_failure')
      return
    }
    if (frame.t === 'reply' && typeof frame.id === 'number') {
      waiting.get(frame.id)?.({
        t: 'reply',
        id: frame.id,
        value: frame.value,
        error: frame.error,
        execution: frame.execution,
      })
      return
    }
    if (expired) return
    if (frame.t === 'event' && frame.name === 'auth.expired') {
      expired = true
      lifetime.abort()
    }
    if (frame.t === 'event') {
      const observers = [...listeners]
      if (frame.name === 'auth.expired') state.end('expired')
      else {
        state.event(frame.name, frame.data)
        if (closed || closing) return
      }
      let data = frame.data
      if (frame.name === 'message.send_status_changed') {
        const m = frame.data as JsonObject
        data = {
          ...(m.body && (m.sendStatus !== 'sent' || m.seq) ? projectMessage(m as Message) : m),
          conversationId: m.conversation_id ?? m.conversationId,
          clientMessageId: m.client_message_id,
          status: m.sendStatus,
          ...(m.id ? { messageId: m.id } : {}),
          ...(typeof m.error === 'string' ? { errorInfo: errorInfo(m.error) } : {}),
        }
      }
      if (frame.name === 'messages.changed') {
        const value = frame.data as { message?: Message }
        if (value?.message?.sendStatus) data = { ...value, message: projectMessage(value.message) }
      }
      for (const handler of observers) {
        try {
          void Promise.resolve(handler({ name: frame.name, data } as Event)).catch(() => {})
        } catch {
          /* 单个订阅者不能中断其他订阅者。 */
        }
      }
    }
  }
  const channel = await host(target, receive)
  function call<T>(op: string, args: JsonObject = {}, options: Options = {}): Promise<T> {
    // 管理器自动释放宿主后，认证失效仍是旧实例不可用的原因。
    if (expired) return Promise.reject(new SDKError('unauthorized', 'not_started'))
    if (closing) return Promise.reject(new SDKError('closed', 'not_started'))
    if (op === 'drafts.save' || op === 'drafts.saveVersion' || op === 'drafts.clear')
      return draftIO<T>(op, args, true)
    return dispatch<T>(op, args, options)
  }
  // 编辑器初次读取也可能是保存前的必要步骤；关闭时保留已启动的读，不再接收新的读请求。
  function draftIO<T>(
    op: 'drafts.save' | 'drafts.saveVersion' | 'drafts.clear' | 'drafts.snapshot',
    args: JsonObject,
    direct = false,
  ): Promise<T> {
    const previous = counter
    const task = dispatch<T>(op, args)
    if (counter !== previous) {
      const id = counter
      // 编辑器自己等待整轮重试；不能用其中某次失败替代最后结果。
      draftWrites.set(id, direct ? task : task.catch(() => {}))
      const done = () => draftWrites.delete(id)
      void task.then(done, done)
    }
    return task
  }
  function dispatch<T>(op: string, args: JsonObject = {}, options: Options = {}): Promise<T> {
    if (closed) return Promise.reject(new SDKError('closed', 'not_started'))
    if (expired) return Promise.reject(new SDKError('unauthorized', 'not_started'))
    const { priority, signal } = options
    if (signal?.aborted) return Promise.reject(new SDKError('cancelled', 'not_started'))
    if (waiting.size >= 2048) return Promise.reject(new SDKError('busy', 'not_started'))
    try {
      if (
        !isJsonInput(args) ||
        (priority !== undefined && !['high', 'normal', 'low'].includes(priority))
      ) {
        return Promise.reject(new SDKError('invalid_arguments', 'not_started'))
      }
    } catch {
      return Promise.reject(new SDKError('invalid_arguments', 'not_started'))
    }
    const id = ++counter
    const repeat =
      reads.has(op) || (op === 'business.request' && args.method === 'GET')
        ? 'read'
        : op === 'messages.forward' && typeof args.clientForwardId === 'string'
          ? 'same_key'
          : 'write'
    return new Promise((resolve, reject) => {
      function cancel() {
        // 保留型读取可能已经在 Worker 完成。接收迟到的成功回执并归还本次引用。
        if (
          (op === 'attachments.get' ||
            op === 'attachments.preview' ||
            op === 'stickers.image' ||
            op === 'avatars.acquire') &&
          args.retain === true
        ) {
          signal?.removeEventListener('abort', cancel)
          reject(new SDKError('cancelled', 'unknown', false, 'unknown', 'read'))
          waiting.set(id, (reply) => {
            waiting.delete(id)
            if (!reply.error) {
              const release =
                op === 'avatars.acquire'
                  ? call('avatars.release', { lease: args.lease })
                  : op === 'stickers.image'
                    ? call('stickers.release', { id: args.id, lease: args.lease })
                    : op === 'attachments.preview'
                      ? call('attachments.releasePreview', {
                          localId: args.localId,
                          lease: args.lease,
                        })
                      : call('attachments.release', {
                          fileId: args.fileId,
                          lease: args.lease,
                        })
              void release.catch(() => {})
            }
          })
          return
        }
        finish({ t: 'reply', id, error: 'cancelled' })
        if (!closed) channel.post({ t: 'cancel', id } satisfies ClientCommand)
      }
      function finish(reply: Reply) {
        waiting.delete(id)
        signal?.removeEventListener('abort', cancel)
        // 新建表情没有服务端幂等键。已投递的请求不能仅凭网络错误自动重放。
        if (reply.error) {
          // 旧宿主只有错误码；在途取消、无回执和无法识别的标记都不得猜测尚未执行。
          const execution =
            reply.execution === 'not_started' || reply.execution === 'rejected'
              ? reply.execution
              : 'unknown'
          reject(new SDKError(reply.error, 'unknown', op !== 'stickers.upload', execution, repeat))
        } else if (expired) reject(new SDKError('unauthorized'))
        else resolve(reply.value as T)
      }
      waiting.set(id, finish)
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        channel.post({
          t: 'call',
          id,
          op,
          args,
          priority,
        } satisfies ClientCommand)
      } catch {
        // 自定义 host 也可能在已投递后抛错，不能以异常推断未执行。
        finish({ t: 'reply', id, error: 'invalid_arguments' })
      }
    })
  }
  function subscribe(handler: (event: Event) => void) {
    if (closed || closing) throw new SDKError('closed')
    if (expired) throw new SDKError('unauthorized')
    listeners.add(handler)
    return () => {
      listeners.delete(handler)
    }
  }
  let reportsDevice = false
  function shutdown(logout: boolean, finalCommand?: string): Promise<void> {
    if (closing) {
      if (logout && !signingOut) return Promise.reject(new SDKError('closed'))
      return !logout && signingOut ? closing.catch(() => {}) : closing
    }
    // 在触发任何用户回调之前建立关闭屏障。账号失效或引擎故障不能再请求落盘。
    signingOut = logout
    const canDrain = !closed && !expired
    const accepted = [...draftWrites.values()]
    closing = Promise.resolve()
      .then(async () => {
        const results = canDrain
          ? await Promise.allSettled([
              ...accepted,
              ...drains.map((run) => Promise.resolve().then(run)),
            ])
          : []
        // 草稿失败也必须尝试撤销登录、释放宿主，绝不把网络登出重放成普通关闭。
        if (finalCommand && !closed && !expired) await dispatch<void>(finalCommand).catch(() => {})
        if (logout) await dispatch<void>('logout')
        else if (reportsDevice && !closed && !expired)
          await dispatch<void>('device.release').catch(() => {})
        const failure = results.find((r) => r.status === 'rejected')
        if (failure) throw failure.reason
      })
      .finally(async () => {
        closed = true
        try {
          await channel.close()
          state.end('closed')
        } catch (error) {
          state.end('failed')
          throw error
        }
      })
    state.end('closing')
    detach(expired ? 'unauthorized' : 'closed', canDrain)
    return closing
  }
  return {
    state,
    call,
    bindMeetingMedia: (media: import('../meeting-media.js').RTCMediaPort) => {
      if (!channel.bindMeetingMedia) throw new SDKError('unsupported_media_host')
      return channel.bindMeetingMedia(media)
    },
    subscribe,
    shutdown,
    expire() {
      if (!closing) receive({ t: 'event', name: 'auth.expired', data: null })
    },
    // 终止故障先停止派发并回收资源，宿主由托管方在交接队列中释放。
    block() {
      if (closed) return
      closed = true
      state.end('failed')
      detach('closed')
    },
    lifetime: lifetime.signal,
    draftIO,
    onDrain: (run: () => Promise<void>) => {
      drains.push(run)
    },
    speechTransport: channel.speech,
    device: {
      /** 上报本设备前台状态，不等同于网络可用性或用户的在线状态。 */
      setForeground: (foreground: boolean) => {
        reportsDevice = true
        return call<void>('device.foreground', { foreground })
      },
    },
  }
}
