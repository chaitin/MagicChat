import type { JsonObject } from './common/types.js'

export type CloudSearchQuery = {
  keyword: string
  conversationId?: string
  senderId?: string
  from?: string
  to?: string
}
export type CloudSearchHit = {
  conversation: { id: string; type: ParentType | 'topic'; name: string; avatar: string }
  message: JsonObject & {
    id: string
    conversation_id: string
    seq: number
    sender: HistorySender
    sender_name: string
    summary: string
    created_at: string
    body: JsonObject
  }
}
export type CloudAttachmentQuery = { conversationId: string; limit?: number; cursor?: string | null }
export type CloudAttachment = {
  message_id: string
  file_id: string
  seq: number
  created_at: string
  name: string
  size_bytes: number
}

export type HistoryPage<T> = { items: T[]; nextCursor: string | null }
export type TopicQuery = {
  parentId: string
  status?: 'all' | 'active' | 'archived'
  cursor?: string | null
  limit?: number
}
type HistorySender = { id: string; type: 'user' | 'app' }
type ParentType = 'direct' | 'group' | 'app'
/** 只读服务端快照，不等同于本地 Conversation。 */
export type TopicSnapshot = JsonObject & {
  id: string
  type: 'topic'
  name: string
  can_send: boolean
  topic: {
    archived: boolean
    participating: boolean
    parent_conversation_id: string
    parent_conversation_name: string
    parent_conversation_type: ParentType
    source_message_id: string
    source_message_seq: number
    source_sender: HistorySender
  }
}
export type TopicDetail = {
  canArchive: boolean
  canParticipate: boolean
  conversation: TopicSnapshot
  parentConversation: { id: string; name: string; type: ParentType }
  sourceMessage: {
    id: string
    seq: number
    sender: HistorySender
    created_at: string
    summary: string
    body?: JsonObject
    reply_to?: JsonObject
    revoked_at?: string
  }
}
