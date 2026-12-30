import { normalizeMeetingCard, type MeetingReference } from './meeting-reference.js'
import { normalizeDocumentCardMetadata, type DocumentCardMetadata } from './document-card.js'
import type { Call, Subscribe, Event, Options, JsonObject } from './common/types.js'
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
export type MessageBody =
  | { type: 'text' | 'markdown'; content: string }
  | ({
      type: 'card'
      title: string
      description: string
      url: string
      rtc?: MeetingReference
    } & DocumentCardMetadata)
  | {
      type: AttachmentKind
      fileId?: string
      name?: string
      sizeBytes?: number
      durationMs?: number
      caption?: string
    }
  | {
      type: 'choice'
      content: string
      selection: 'single' | 'multiple'
      options: { id: string; label: string }[]
    }
  | { type: 'system'; content?: string }
  | { type: 'unknown'; raw: JsonObject }

/** 只投影已知正文，不改变原始消息、扩展字段和云端 JSON。撤回消息没有正文。 */
export function readMessageBody(body: JsonObject | undefined): MessageBody | undefined {
  if (!body) return undefined
  const meeting = normalizeMeetingCard(body)
  if (meeting) return meeting
  const { type, content, selection, options } = body
  if ((type === 'text' || type === 'markdown') && typeof content === 'string')
    return {
      type,
      content,
    }
  if (
    type === 'card' &&
    typeof body.title === 'string' &&
    typeof body.url === 'string' &&
    typeof body.description === 'string'
  )
    return {
      type,
      title: body.title,
      description: body.description,
      url: body.url,
      ...normalizeDocumentCardMetadata(body),
    }
  if (type === 'system') return { type, content: typeof content === 'string' ? content : undefined }
  if (
    type === 'choice' &&
    typeof content === 'string' &&
    (selection === 'single' || selection === 'multiple') &&
    Array.isArray(options) &&
    options.every((v) => typeof v?.id === 'string' && typeof v.label === 'string')
  )
    return { type, content, selection, options }
  if (type === 'image' || type === 'file' || type === 'voice' || type === 'video') {
    const duration =
      typeof body.duration_ms === 'string' ? Number(body.duration_ms) : body.duration_ms
    return {
      type,
      fileId: typeof body.file_id === 'string' ? body.file_id : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      sizeBytes: typeof body.size_bytes === 'number' ? body.size_bytes : undefined,
      durationMs:
        typeof duration === 'number' && Number.isSafeInteger(duration) ? duration : undefined,
      caption: typeof body.caption === 'string' ? body.caption : undefined,
    }
  }
  return { type: 'unknown', raw: body }
}
export interface Message extends JsonObject {
  localId: number
  id?: string
  seq?: number
  body?: JsonObject
  conversation_id: string
  conversationId: string
  clientMessageId?: string
  client_message_id?: string
  sendStatus: 'pending' | 'retrying' | 'sent' | 'failed'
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

function concerns(event: Event, conversationId: string) {
  if (event.name === 'messages.changed') return event.data.conversationId === conversationId
  if (event.name !== 'message.send_status_changed') return false
  return event.data.conversationId === conversationId
}

export function messagesAPI(call: Call, subscribe: Subscribe) {
  function sendAttachment<K extends AttachmentKind>(
    kind: K,
    input: AttachmentMessage & (K extends 'voice' ? { durationMs: number } : unknown),
    o?: Options,
  ) {
    return withSource(input, (args) =>
      call<Message>('messages.sendAttachment', { ...args, kind }, o),
    )
  }
  return {
    sendAttachment,
    sendFile: (input: AttachmentMessage, o?: Options) => sendAttachment('file', input, o),
    sendImage: (input: AttachmentMessage, o?: Options) => sendAttachment('image', input, o),
    sendVideo: (input: AttachmentMessage, o?: Options) => sendAttachment('video', input, o),
    sendVoice: (input: AttachmentMessage & { durationMs: number }, o?: Options) =>
      sendAttachment('voice', input, o),
    get: (id: string, o?: Options) => call<Message | null>('messages.get', { id }, o),
    search: (a: SearchQuery, o?: Options) => call<MessageResults>('messages.search', a, o),
    /** 在线检索最近一年内的授权消息，服务端最多返回 10 条，不写入本地历史。 */
    searchCloud: (query: CloudSearchQuery, o?: Options) =>
      call<{ items: CloudSearchHit[] }>('messages.searchCloud', query, o),
    listAttachments: (a: FileQuery, o?: Options) =>
      call<MessageResults>('messages.attachments', a, o),
    /** 按服务端游标列出会话文件记录，不自动下载文件。 */
    listCloudAttachments: (query: CloudAttachmentQuery, o?: Options) =>
      call<HistoryPage<CloudAttachment>>('messages.cloudAttachments', query, o),
    pending: (o?: Options) => call<Message[]>('messages.pending', {}, o),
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
      },
      o?: Options,
    ) => call<Message>('messages.send', a, o),
    retry: (localId: number, o?: Options) => call<Message>('messages.retry', { localId }, o),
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
    list: (a: MessageQuery, o?: Options) => call<Page>('messages.list', a, o),
    locate: (a: LocateQuery, o?: Options) =>
      call<Page & { targetIndex: number }>('messages.locate', a, o),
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
      return watchQuery(
        subscribe,
        async () => {
          const page = await call<Page>('messages.list', {
            ...query,
            localOnly: !initial,
          })
          initial = false
          return page
        },
        (e) =>
          concerns(e, query.conversationId) ||
          (e.name === 'conversations.changed' && e.data.removed.includes(query.conversationId)),
        handler,
        onError,
      )
    },
  }
}
