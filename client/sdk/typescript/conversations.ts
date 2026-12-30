import type { Call, Subscribe, JsonObject, Options } from './common/types.js'
import { watchQuery } from './common/subscription.js'
import { serverTime } from './common/projection.js'
import type { LinkedProfile } from './contacts.js'

export type UnreadSummary = { total: number; unmuted: number; conversations: number; mentioned: number }
export type ConversationQuery = {
  offset?: number
  limit?: number
  includeHidden?: boolean
  parentId?: string
  refresh?: boolean
}
export type Conversation = JsonObject & {
  entityProfile?: LinkedProfile
  name: string
  avatar?: string | null
  memberCount?: number
  profilePending?: boolean
  lastMessage?: {
    id: string
    seq: number
    type: string | null
    summary: string
    /** 摘要使用的资料 ID，仅用于本地资料变更时重读。 */
    mentionIds?: string[]
    senderId: string | null
    senderName: string | null
    senderProfile?: LinkedProfile
    createdAt: number | null
    revoked: boolean
  } | null
  lastMessageSeq: number
  /** 服务端最后消息时间（毫秒）。 */
  lastMessageAt?: number | null
  lastEventSeq?: number
  historyVisibleFromSeq?: number
  lastMentionedSeq?: number
  lastChoiceSeq?: number
  topicName?: string
  /** 本地有效位置，包含待上报进度和可见历史起点。 */
  lastReadSeq: number
  /** 仅服务端确认的已读位置。 */
  confirmedReadSeq: number
  unreadCount: number
  mentioned: boolean
  readPending: boolean
  isBuiltinAssistant: boolean
  canSend: boolean | null
  canModerateMessages: boolean | null
  createdAt: number | null
  parentId: string | null
  archived?: boolean
  participating?: boolean
  last_message_at?: string | null
  id: string
  type: 'direct' | 'group' | 'app' | 'topic'
  last_message_seq: number
  last_event_seq: number
  last_read_seq?: number
  history_visible_from_seq: number
  hidden: boolean
  muted: boolean
  pinned: boolean
}

// 只投影原始字段；不在 TS 重算已读、未读和权限。单项、列表、订阅共用此入口。
function projectConversation(row: Conversation): Conversation {
  return {
    ...row,
    lastMessageAt: serverTime(row.last_message_at),
    lastEventSeq: row.last_event_seq,
    historyVisibleFromSeq: row.history_visible_from_seq,
    lastMentionedSeq: typeof row.last_mentioned_seq === 'number' ? row.last_mentioned_seq : 0,
    lastChoiceSeq: typeof row.last_choice_seq === 'number' ? row.last_choice_seq : 0,
    topicName: typeof row.topic_name === 'string' ? row.topic_name : undefined,
  }
}

// 只保存当前订阅用到的资料 ID，不保存第二份会话数据。资料尚未齐全时保守重读。
function referencedProfiles(rows: Conversation[]): Set<string> | undefined {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.profilePending) return undefined
    if (row.entityProfile) ids.add(row.entityProfile.id)
    if (row.lastMessage?.senderId) ids.add(row.lastMessage.senderId)
    for (const id of row.lastMessage?.mentionIds ?? []) ids.add(id)
  }
  return ids
}

export function conversationsAPI(call: Call, subscribe: Subscribe) {
  function watchConversations<T>(
    query: ConversationQuery | null,
    handler: (v: T) => void,
    onError?: (e: unknown) => void,
  ) {
    let first = true,
      reload = true
    const changes = new Map<string, JsonObject>()
    let referenced: Set<string> | undefined
    return watchQuery(
      subscribe,
      () => {
        const args = {
          ...query,
          refresh: first && query?.refresh,
          ...(reload ? {} : { targets: [...changes.values()] }),
        }
        if (reload) referenced = undefined
        first = reload = false
        changes.clear()
        return query ? call<T>('conversations.list', args) : call<T>('conversations.unread')
      },
      (e) => {
        if (e.name === 'conversations.changed') reload = true
        else if (query && e.name === 'profiles.invalidated' && e.data.id) {
          if (referenced && !referenced.has(e.data.id)) return false
          const type = e.data.type ?? String(e.data.scope).slice(0, -1)
          changes.set(type + e.data.id, { type, id: e.data.id })
        } else if (query && e.name === 'profiles.changed') {
          if (referenced && ![...e.data.ids, ...e.data.removed].some((id) => referenced?.has(id)))
            return false
        } else return false
        return true
      },
      (value: T) => {
        if (query && Array.isArray(value)) referenced = referencedProfiles(value)
        handler(value)
      },
      onError,
    )
  }
  return {
    get: (id: string, o?: Options & { refresh?: boolean }) =>
      call<Conversation | null>('conversations.get', { id, refresh: o?.refresh }, o).then(
        (row) => row && projectConversation(row),
      ),
    create: (
      input:
        | { type: 'direct'; userId: string }
        | { type: 'app'; appId: string }
        | { type: 'group'; name: string; memberIds: string[]; appIds?: string[] },
      o?: Options,
    ) => call<{ id: string; syncPending: boolean }>('conversations.create', input, o),
    markRead: (conversationId: string, upToSeq: number, o?: Options) =>
      call<{ lastReadSeq: number; pending: boolean }>('read', { conversationId, upToSeq }, o),
    pin: (conversationId: string, enabled = true, o?: Options) =>
      call<JsonObject>('pin', { conversationId, enabled }, o),
    mute: (conversationId: string, enabled = true, o?: Options) =>
      call<JsonObject>('mute', { conversationId, enabled }, o),
    dismiss: (conversationId: string, o?: Options) => call<JsonObject>('dismiss', { conversationId }, o),
    restore: (conversationId: string, o?: Options) => call<JsonObject>('restore', { conversationId }, o),
    list: (args: ConversationQuery = {}, o?: Options) =>
      call<Conversation[]>('conversations.list', args, o).then((rows) => rows.map(projectConversation)),
    watch: (
      query: ConversationQuery,
      handler: (rows: Conversation[]) => void,
      onError?: (err: unknown) => void,
    ) => watchConversations<Conversation[]>(query, (rows) => handler(rows.map(projectConversation)), onError),
    getUnreadSummary: (o?: Options) => call<UnreadSummary>('conversations.unread', {}, o),
    watchUnreadSummary: (handler: (value: UnreadSummary) => void, onError?: (err: unknown) => void) =>
      watchConversations(null, handler, onError),
  }
}
