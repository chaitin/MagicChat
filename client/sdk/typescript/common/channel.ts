import type { Target, Frame } from '../../hosts/common/protocol.js'
import type { ClientCommand, Reply } from '../../hosts/common/frames.js'
import { isJsonInput } from './arguments.js'
import { SDKError, errorInfo, type Options, type JsonObject, type Event } from './types.js'

export interface Channel {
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
  let counter = 0,
    closed = false,
    expired = false
  let closing: Promise<void> | undefined
  let signingOut = false
  const listeners = new Set<(event: Event) => void>()
  const waiting = new Map<number, (reply: Reply) => void>()
  function detach(code: string) {
    for (const [id, finish] of waiting) finish({ t: 'reply', id, error: code })
    listeners.clear()
  }
  const channel = await host(target, (frame) => {
    if (closed) return
    if (frame.t === 'fatal') {
      closed = true
      // 在清空订阅前通知宿主撤下旧页面。不得把原生异常内容带入业务事件。
      for (const handler of [...listeners]) {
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
    if (frame.t === 'event' && frame.name === 'auth.expired') expired = true
    if (frame.t === 'event') {
      let data = frame.data
      if (frame.name === 'message.send_status_changed') {
        const m = frame.data as JsonObject
        data = {
          ...m,
          conversationId: m.conversation_id ?? m.conversationId,
          clientMessageId: m.client_message_id,
          status: m.sendStatus,
          ...(m.id ? { messageId: m.id } : {}),
          ...(typeof m.error === 'string' ? { errorInfo: errorInfo(m.error) } : {}),
        }
      }
      for (const handler of [...listeners]) {
        try {
          void Promise.resolve(handler({ name: frame.name, data } as Event)).catch(() => {})
        } catch {
          /* 单个订阅者不能中断其他订阅者。 */
        }
      }
    }
  })
  function call<T>(op: string, args: JsonObject = {}, options: Options = {}): Promise<T> {
    if (closed || closing) return Promise.reject(new SDKError('closed', 'not_started'))
    if (expired) return Promise.reject(new SDKError('unauthorized', 'not_started'))
    const { priority, signal } = options
    if (signal?.aborted) return Promise.reject(new SDKError('cancelled', 'not_started'))
    if (waiting.size >= 2048) return Promise.reject(new SDKError('busy', 'not_started'))
    try {
      if (!isJsonInput(args) || (priority !== undefined && !['high', 'normal', 'low'].includes(priority))) {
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
        if ((op === 'attachments.get' || op === 'stickers.image') && args.retain === true) {
          signal?.removeEventListener('abort', cancel)
          reject(new SDKError('cancelled', 'unknown', false, 'unknown', 'read'))
          waiting.set(id, (reply) => {
            waiting.delete(id)
            if (!reply.error) {
              const release =
                op === 'stickers.image'
                  ? call('stickers.release', { id: args.id, lease: args.lease })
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
            reply.execution === 'not_started' || reply.execution === 'rejected' ? reply.execution : 'unknown'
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
  function shutdown(logout: boolean): Promise<void> {
    if (closing) {
      if (logout && !signingOut) return Promise.reject(new SDKError('closed'))
      return !logout && signingOut ? closing.catch(() => {}) : closing
    }
    // 先切断业务入口和旧等待者，再等设备租约释放；只有本次关闭命令需要回执。
    signingOut = logout
    detach('closed')
    const final = logout
      ? call<void>('logout')
      : reportsDevice && !closed && !expired
        ? call<void>('device.release').catch(() => {})
        : Promise.resolve()
    closing = final.finally(async () => {
      closed = true
      await channel.close()
    })
    return closing
  }
  return {
    call,
    subscribe,
    shutdown,
    device: {
      /** 上报本设备前台状态，不等同于网络可用性或用户的在线状态。 */
      setForeground: (foreground: boolean) => {
        reportsDevice = true
        return call<void>('device.foreground', { foreground })
      },
    },
  }
}
