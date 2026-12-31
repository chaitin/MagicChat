import type { Call, Subscribe, Event, Options, JsonObject } from './common/types.js'
import { projectMessage, type Message } from './messages/model.js'
export {
  readMessageBody,
  type Message,
  type MessageBody,
  type PendingMessage,
  type FailedMessage,
  type ConfirmedMessage,
} from './messages/model.js'
import { watchQuery } from './common/subscription.js'
import { withSource, type AttachmentKind, type AttachmentMessage } from './attachments.js'
import type {
  CloudSearchHit,
  CloudSearchQuery,
  CloudAttachment,
  CloudAttachmentQuery,
  HistoryPage,
} from './history.js'
import type { LinkedProfile } from './contacts.js'

export type ForwardInput = {
  clientForwardId: string
  sourceConversationId: string
  messageIds: string[]
  targetConversationIds: string[]
  mode?: 'separate' | 'merged'
}
export type ForwardResult = {
  clientForwardId: string
  sentCount: number
  failedCount: number
  results: (
    | {
        conversationId: string
        status: 'sent'
        syncPending: boolean
        messageIds: string[]
      }
    | {
        conversationId: string
        status: 'failed'
        error: { code: string; message: string }
      }
  )[]
}
export type MessageResults = { items: Message[]; nextCursor: string | null }
export type SearchQuery = {
  conversationId?: string
  keyword: string
  cursor?: string | null
  limit?: number
}
export type FileQuery = {
  conversationId: string
  type?: AttachmentKind
  keyword?: string
  cursor?: string | null
  limit?: number
}
function projectPage<T extends Page>(page: T): T {
  return { ...page, messages: page.messages.map(projectMessage) }
}
function projectResults(result: MessageResults): MessageResults {
  return { ...result, items: result.items.map(projectMessage) }
}
export type Page = {
  messages: Message[]
  hasMoreBefore: boolean
  hasMoreAfter: boolean
  gap: boolean
  sourceMessage: JsonObject | null
}
export type MessageQuery = {
  conversationId: string
  limit?: number
  refresh?: boolean
} & ({ beforeSeq?: number; afterSeq?: never } | { afterSeq: number; beforeSeq?: never })
export type LocateQuery = {
  conversationId: string
  before?: number
  after?: number
} & ({ messageId: string; seq?: never } | { seq: number; messageId?: never })

/** Callable release handle; scoped reads bind pages to this display window. */
export type UIMessageWindow = (() => void) & {
  list?: (query: MessageQuery & { localOnly?: boolean }, options?: Options) => Promise<Page>
  locate?: (query: LocateQuery, options?: Options) => Promise<Page & { targetIndex: number }>
}

function concerns(event: Event, conversationId: string) {
  if (event.name === 'messages.changed') return event.data.conversationId === conversationId
  if (event.name !== 'message.send_status_changed') return false
  return event.data.conversationId === conversationId
}

export function messagesAPI(call: Call, subscribe: Subscribe) {
  let nextWindow = 0
  const activeWindows = new Map<string, Set<string>>()
  const singleWindow = (cid: string) => {
    const windows = activeWindows.get(cid)
    return windows?.size === 1 ? windows.values().next().value : undefined
  }
  // 既有宿主实现的 Client 仍然可赋值；新内核随包提供失败消息处理能力。
  const local: {
    /** Bind displayed history pages to one lifecycle. Close when the window loses focus. */
    observeUIWindow?: (conversationId: string) => UIMessageWindow
    /** 用同一图片转换得到的 WebP 重试，沿用原键、说明、引用及原件预览。 */
    retryImage?: (
      input: {
        conversationId: string
        localId: number
        clientMessageId: string
        source: string | Blob
      },
      o?: Options,
    ) => Promise<Message>
    /** 仅移除本机未确认的终态失败记录，不会撤回远端消息。 */
    deleteFailed?: (
      input: {
        conversationId: string
        localId: number
        clientMessageId: string
      },
      o?: Options,
    ) => Promise<null>
  } = {
    observeUIWindow,
    deleteFailed: (input, o) => call<null>('messages.deleteFailed', input, o),
    retryImage: (input, o) =>
      withSource(input, (args) => call<Message>('messages.retryImage', args, o)).then(
        projectMessage,
      ),
  }
  function observeUIWindow(conversationId: string) {
    // Window IDs are scoped to this Client, not security tokens or global identities.
    const windowId = '00000000-0000-4000-8000-' + (++nextWindow).toString(16).padStart(12, '0')
    const windows = activeWindows.get(conversationId) ?? new Set<string>()
    windows.add(windowId)
    activeWindows.set(conversationId, windows)
    const opened = call('messages.uiWindow.open', { conversationId, windowId })
    void opened.catch(() => {})
    let active = true
    const release = () => {
      if (!active) return
      active = false
      windows.delete(windowId)
      if (!windows.size) activeWindows.delete(conversationId)
      void opened
        .then(() => call('messages.uiWindow.close', { conversationId, windowId }))
        .catch(() => {})
    }
    function scoped(query: { conversationId: string }) {
      if (!active) throw Error('window_closed')
      if (query.conversationId !== conversationId) throw Error('invalid_conversation')
      return { ...query, windowId }
    }
    return Object.assign(release, {
      list: async (query: MessageQuery & { localOnly?: boolean }, options?: Options) =>
        projectPage(await call<Page>('messages.list', scoped(query), options)),
      locate: async (query: LocateQuery, options?: Options) =>
        projectPage(
          await call<Page & { targetIndex: number }>('messages.locate', scoped(query), options),
        ),
    })
  }
  function sendAttachment<K extends AttachmentKind>(
    kind: K,
    input: AttachmentMessage & (K extends 'voice' ? { durationMs: number } : unknown),
    o?: Options,
  ) {
    return withSource(input, (args) =>
      call<Message>('messages.sendAttachment', { ...args, kind }, o),
    ).then(projectMessage)
  }
  return {
    sendAttachment,
    sendSticker: (
      {
        conversationId,
        stickerId,
        replyToMessageId,
      }: {
        conversationId: string
        stickerId: string
        replyToMessageId?: string
      },
      o?: Options,
    ) =>
      call<Message>(
        'messages.send',
        {
          conversationId,
          body: { type: 'sticker', sticker_id: stickerId },
          replyToMessageId,
        },
        o,
      ).then(projectMessage),
    sendFile: (input: AttachmentMessage, o?: Options) => sendAttachment('file', input, o),
    sendImage: (input: AttachmentMessage, o?: Options) => sendAttachment('image', input, o),
    sendVideo: (input: AttachmentMessage, o?: Options) => sendAttachment('video', input, o),
    sendVoice: (input: AttachmentMessage & { durationMs: number }, o?: Options) =>
      sendAttachment('voice', input, o),
    get: (id: string, o?: Options) =>
      call<Message | null>('messages.get', { id }, o).then((row) => row && projectMessage(row)),
    search: (a: SearchQuery, o?: Options) =>
      call<MessageResults>('messages.search', a, o).then(projectResults),
    /** 在线检索最近一年内的授权消息，服务端最多返回 10 条，不写入本地历史。 */
    searchCloud: (query: CloudSearchQuery, o?: Options) =>
      call<{ items: CloudSearchHit[] }>('messages.searchCloud', query, o),
    listAttachments: (a: FileQuery, o?: Options) =>
      call<MessageResults>('messages.attachments', a, o).then(projectResults),
    /** 按服务端游标列出会话文件记录，不自动下载文件。 */
    listCloudAttachments: (query: CloudAttachmentQuery, o?: Options) =>
      call<HistoryPage<CloudAttachment>>('messages.cloudAttachments', query, o),
    pending: (o?: Options) =>
      call<Message[]>('messages.pending', {}, o).then((rows) => rows.map(projectMessage)),
    forward: (input: ForwardInput, o?: Options) =>
      call<ForwardResult>('messages.forward', input, o),
    listReactionUsers: (conversationId: string, messageId: string, text: string, o?: Options) =>
      call<
        {
          id: string
          name: string
          type?: 'user' | 'app'
          profile?: LinkedProfile
        }[]
      >('messages.reactionUsers', { conversationId, messageId, text }, o),
    /** 成功仅表示本地受理。提交后取消等待不撤销发送，不要重新创建消息。 */
    send: (
      a: {
        conversationId: string
        body: JsonObject
        replyToMessageId?: string
        consumeDraft?: { revision: number }
      },
      o?: Options,
    ) =>
      call<Message>(a.consumeDraft ? 'messages.sendWithDraft' : 'messages.send', a, o).then(
        projectMessage,
      ),
    retry: (localId: number, o?: Options) =>
      call<Message>('messages.retry', { localId }, o).then(projectMessage),
    ...local,
    revoke: (conversationId: string, messageId: string, o?: Options) =>
      call<JsonObject>('messages.revoke', { conversationId, messageId }, o),
    react: (
      ...args:
        | [
            {
              conversationId: string
              messageId: string
              text: string
              reacted: boolean
            },
            Options?,
          ]
        | [string, string, string, boolean, Options?]
    ) => {
      if (typeof args[0] !== 'string')
        return call<JsonObject>('react', args[0], args[1] as Options | undefined)
      const [conversationId, messageId, text, reacted, o] = args
      return call<JsonObject>('react', { conversationId, messageId, text, reacted }, o)
    },
    vote: (
      ...args:
        | [{ conversationId: string; messageId: string; optionIds: string[] }, Options?]
        | [string, string, string[], Options?]
    ) => {
      if (typeof args[0] !== 'string')
        return call<JsonObject>('vote', args[0], args[1] as Options | undefined)
      const [conversationId, messageId, optionIds, o] = args
      return call<JsonObject>('vote', { conversationId, messageId, optionIds }, o)
    },
    /** localOnly 不补拉历史；活跃窗口中新显示的选择仍会后台校准。watch 管理首次查询与重读。 */
    list: (a: MessageQuery & { localOnly?: boolean }, o?: Options) =>
      call<Page>(
        'messages.list',
        {
          ...a,
          windowId: singleWindow(a.conversationId),
        },
        o,
      ).then(projectPage),
    locate: (a: LocateQuery, o?: Options) =>
      call<Page & { targetIndex: number }>(
        'messages.locate',
        {
          ...a,
          windowId: singleWindow(a.conversationId),
        },
        o,
      ).then(projectPage),
    subscribe: (conversationId: string, fn: (e: Event) => void) =>
      subscribe((e) => {
        if (concerns(e, conversationId)) fn(e)
      }),
    // 先订阅再抓取首屏，查询中的变化合并成一次重新读取，避免订阅空窗。
    watch: (
      query: MessageQuery,
      handler: (page: Page) => void,
      onError?: (reason: unknown) => void,
    ) => {
      let initial = true
      const release = observeUIWindow(query.conversationId)
      const stop = watchQuery(
        subscribe,
        async () => {
          const page = await release.list({
            ...query,
            localOnly: !initial,
          })
          initial = false
          return projectPage(page)
        },
        (e) =>
          concerns(e, query.conversationId) ||
          (e.name === 'conversations.changed' && e.data.removed.includes(query.conversationId)),
        handler,
        onError,
      )
      return () => {
        stop()
        release()
      }
    },
  }
}
