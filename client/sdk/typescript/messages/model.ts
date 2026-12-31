import { uiChoiceView, type UIChoiceView } from '../ui-message.ts'
import type { JsonObject } from '../common/types.js'
import { serverTime } from '../common/projection.js'
import type { PendingAttachmentRef } from '../attachments.js'
import {
  readConfirmedBody,
  readPendingBody,
  type ConfirmedBody,
  type PendingBody,
} from '../portable/message-body.ts'

export type UnknownBody = { type: 'unknown'; raw: JsonObject }
export type MessageBody = ConfirmedBody | PendingBody | UnknownBody

// 已确认消息必须满足完整协议。单独传入正文时允许解析还没有 file_id 的上传占位。
export function readMessageBody(body: JsonObject | undefined): MessageBody | undefined {
  if (!body) return undefined
  return readConfirmedBody(body) ?? readPendingBody(body) ?? { type: 'unknown', raw: body }
}

type MessageBase = JsonObject & {
  /** Monotonic revision of public content, independent of reactions and choices. */
  content_version?: number
  uiChoice?: UIChoiceView
  localId: number
  conversationId: string
  conversation_id: string
  /** 服务端创建时间（毫秒）；本地待发没有服务端时间。 */
  createdAt?: number | null
  senderId?: string
  senderType?: 'user' | 'app' | 'system'
  senderName?: string
  replyToMessageId?: string
  revoked?: boolean
  revokedAt?: number | null
  summary?: string
  /** 保留服务端原始 JSON；业务读取 parsedBody。 */
  body?: JsonObject
  client_message_id?: string
}
export type ConfirmedMessage = MessageBase & {
  sendStatus: 'sent'
  id: string
  seq: number
  clientMessageId?: string
  localCreatedAt?: never
  draftConsumed?: never
  attachmentRef?: { type: 'remote'; fileId: string }
  parsedBody?: ConfirmedBody | UnknownBody
}
type LocalMessage = MessageBase & {
  localCreatedAt: number
  clientMessageId: string
  id?: never
  seq?: never
  draftConsumed?: boolean
  attachmentRef?: PendingAttachmentRef
  parsedBody?: MessageBody
}
export type PendingMessage = LocalMessage & { sendStatus: 'pending' | 'retrying' }
export type FailedMessage = LocalMessage & { sendStatus: 'failed'; error?: string }
export type Message = ConfirmedMessage | PendingMessage | FailedMessage

/** 只用于完整记录；无正文的轻量投递回执仍是 SendStatusChanged。 */
export function projectMessage(row: Message): Message {
  const body = row.body
  const sender = row.sender as JsonObject | undefined
  const senderType = sender?.type
  const revoked = row.revoked === true || row.revoked_at != null || body?.type === 'revoked'
  const fields = {
    createdAt: row.sendStatus === 'sent' ? serverTime(row.created_at) : null,
    senderId: typeof sender?.id === 'string' ? sender.id : undefined,
    senderType:
      senderType === 'user' || senderType === 'app' || senderType === 'system'
        ? senderType
        : undefined,
    senderName: typeof row.sender_name === 'string' ? row.sender_name : undefined,
    replyToMessageId:
      typeof row.reply_to_message_id === 'string' ? row.reply_to_message_id : undefined,
    revoked,
    revokedAt: serverTime(row.revoked_at),
  } as const
  if (row.sendStatus === 'sent') {
    if (!row.id || !Number.isSafeInteger(row.seq) || row.seq <= 0)
      throw new Error('bad_message_identity')
    const parsedBody =
      body && !revoked
        ? (readConfirmedBody(body) ?? { type: 'unknown' as const, raw: body })
        : undefined
    return { ...row, ...fields, parsedBody, uiChoice: revoked ? undefined : uiChoiceView(row) }
  }
  return { ...row, ...fields, parsedBody: readMessageBody(body) }
}
