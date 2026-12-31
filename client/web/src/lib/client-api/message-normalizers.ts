import { messageContentVersion } from "../../../../shared/message-content-version"
import { ClientDataRequestError } from "./core"
import { readConfirmedBody } from "@/sdk/message-body"
import type {
  MessageDelegatedByResponse,
  MessageReplyToResponse,
  MessageTopicReplyResponse,
  MessageBodyResponse,
  MessageReactionUserResponse,
  MessageResponse,
  MessagePageResponse,
  MarkConversationReadResponse,
  TemporaryFileReadURLResponse,
  ClientMessageDelegatedBy,
  ClientMessageReplyTo,
  ClientMessageBody,
  ClientMessage,
  ClientMessageChoiceState,
  ClientMessageReaction,
  ClientMessagePage,
  ClientMessageTopicReply,
  TemporaryFileReadURL,
  MarkConversationReadResult,
} from "./types"

const temporaryFileReadURLCacheSafetyWindowMs = 5 * 60 * 1000

export function normalizeMarkConversationReadResult(
  result: MarkConversationReadResponse | undefined
): MarkConversationReadResult {
  if (
    !result?.conversation_id ||
    typeof result.last_read_seq !== "number" ||
    typeof result.unread_count !== "number"
  ) {
    throw new ClientDataRequestError("标记会话已读响应格式不正确")
  }

  return {
    conversationId: result.conversation_id,
    lastReadSeq: result.last_read_seq,
    unreadCount: result.unread_count,
  }
}

export function normalizeMessage(
  message: MessageResponse | undefined
): ClientMessage {
  return normalizeProjectedMessage(message)
}

export function normalizeProjectedMessage(
  message: MessageResponse | undefined,
  projectedBody?: ClientMessageBody
): ClientMessage {
  const senderType = normalizeMessageSenderType(message?.sender?.type)
  const senderId = message?.sender?.id ?? ""
  const revokedAt = message?.revoked_at
  if (
    !message?.conversation_id ||
    !message.created_at ||
    !message.id ||
    !message.sender ||
    (senderType !== "system" && !senderId) ||
    typeof message.seq !== "number" ||
    (revokedAt !== undefined && typeof revokedAt !== "string")
  ) {
    throw new ClientDataRequestError("消息响应格式不正确")
  }

  const normalized: ClientMessage = {
    body: revokedAt
      ? normalizeRevokedMessageBody(message.editable_body)
      : (projectedBody ?? normalizeClientMessageBody(message.body)),
    clientMessageId: message.client_message_id ?? "",
    conversationId: message.conversation_id,
    createdAt: message.created_at,
    id: message.id,
    ...(messageContentVersion(message.content_version) ? { contentVersion: messageContentVersion(message.content_version) } : {}),
    reactionVersion: normalizeReactionVersion(message.reaction_version),
    reactions: normalizeMessageReactions(message.reactions),
    sender: {
      id: senderId,
      type: senderType,
    },
    seq: message.seq,
  }
  if (message.virtual_type === "topic_source") {
    normalized.virtualType = "topic_source"
  }
  if (
    normalized.body.type === "unsupported" &&
    typeof message.summary === "string"
  ) {
    normalized.body = { ...normalized.body, summary: message.summary }
  }
  if (normalized.body.type === "ui") normalized.summary = message.summary
  if (normalized.body.type === "sticker") {
    normalized.summary =
      typeof message.summary === "string" && message.summary.trim()
        ? message.summary
        : "[表情]"
  }
  if (normalized.body.type === "choice") {
    normalized.choice = normalizeMessageChoiceState(message.choice)
  }
  const delegatedBy = normalizeMessageDelegatedBy(message.delegated_by)
  if (delegatedBy) {
    normalized.delegatedBy = delegatedBy
  }
  const replyTo = normalizeMessageReplyTo(message.reply_to)
  if (replyTo) {
    normalized.replyTo = replyTo
  }
  if (message.topic) {
    if (!message.topic.conversation_id) {
      throw new ClientDataRequestError("消息话题信息响应格式不正确")
    }
    normalized.topic = {
      archived: Boolean(message.topic.archived),
      conversationId: message.topic.conversation_id,
      recentReplies: (message.topic.recent_replies ?? []).map(
        normalizeMessageTopicReply
      ),
    }
  }
  if (message.reply_to_message_id) {
    normalized.replyToMessageId = message.reply_to_message_id
  }
  if (revokedAt) {
    normalized.revokedAt = revokedAt
    if (message.revoked_by_user_id) {
      normalized.revokedByUserId = message.revoked_by_user_id
    }
  }

  return normalized
}

function normalizeRevokedMessageBody(
  editableBody: MessageResponse["editable_body"]
): Extract<ClientMessageBody, { type: "revoked" }> {
  const normalizedEditableBody = normalizeClientMessageBody(editableBody)

  return normalizedEditableBody.type === "text" ||
    normalizedEditableBody.type === "markdown"
    ? { editableBody: normalizedEditableBody, type: "revoked" }
    : { type: "revoked" }
}

export function normalizeMessageReactions(
  reactions: MessageResponse["reactions"]
): ClientMessageReaction[] {
  if (reactions == null) {
    return []
  }
  if (!Array.isArray(reactions)) {
    throw new ClientDataRequestError("消息表情响应格式不正确")
  }
  return reactions.map((reaction) => {
    if (
      typeof reaction?.text !== "string" ||
      reaction.text === "" ||
      typeof reaction.count !== "number" ||
      !Number.isInteger(reaction.count) ||
      reaction.count <= 0 ||
      (reaction.reacted_by_me !== undefined &&
        typeof reaction.reacted_by_me !== "boolean")
    ) {
      throw new ClientDataRequestError("消息表情响应格式不正确")
    }
    return {
      count: reaction.count,
      reactedByMe: Boolean(reaction.reacted_by_me),
      text: reaction.text,
      users: normalizeMessageReactionUsers(reaction.users),
    }
  })
}

export function normalizeMessageReactionUsers(
  value: MessageReactionUserResponse[] | undefined
) {
  if (value === undefined) return []
  if (
    !Array.isArray(value) ||
    value.some((user) => typeof user?.id !== "string" || user.id.trim() === "")
  ) {
    throw new ClientDataRequestError("消息表情响应格式不正确")
  }
  return value.map((user) => ({
    id: user.id!,
    name: user.name ?? "",
    ...(user.type === "app" ? { type: "app" as const } : {}),
  }))
}

function normalizeReactionVersion(value: number | undefined) {
  if (value === undefined) {
    return 0
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ClientDataRequestError("消息表情版本格式不正确")
  }
  return value
}

function normalizeMessageTopicReply(
  reply: MessageTopicReplyResponse
): ClientMessageTopicReply {
  const senderType = normalizeMessageSenderType(reply?.sender?.type)
  const senderId = reply?.sender?.id ?? ""
  if (
    !reply?.id ||
    !reply.created_at ||
    !reply.sender ||
    !senderId ||
    (senderType !== "user" && senderType !== "app") ||
    typeof reply.summary !== "string"
  ) {
    throw new ClientDataRequestError("话题回复摘要响应格式不正确")
  }
  return {
    createdAt: reply.created_at,
    id: reply.id,
    sender: { id: senderId, type: senderType },
    summary: reply.summary,
  }
}

export function normalizeClientMessageBody(
  body: MessageBodyResponse | undefined
): ClientMessageBody {
  return readConfirmedBody(body) ?? { type: "unsupported" }
}

function normalizeMessageDelegatedBy(
  delegatedBy: MessageDelegatedByResponse | null | undefined
): ClientMessageDelegatedBy | undefined {
  if (!delegatedBy) {
    return undefined
  }
  if (
    !delegatedBy.id ||
    !delegatedBy.name ||
    (delegatedBy.type !== "user" && delegatedBy.type !== "app")
  ) {
    throw new ClientDataRequestError("消息代发信息响应格式不正确")
  }

  return {
    id: delegatedBy.id,
    name: delegatedBy.name,
    type: delegatedBy.type,
  }
}

function normalizeMessageReplyTo(
  replyTo: MessageReplyToResponse | null | undefined
): ClientMessageReplyTo | undefined {
  if (!replyTo) {
    return undefined
  }

  const senderType = normalizeMessageSenderType(replyTo.sender?.type)
  const senderId = replyTo.sender?.id ?? ""
  if (
    !replyTo.id ||
    !replyTo.sender ||
    (senderType !== "system" && !senderId) ||
    typeof replyTo.seq !== "number" ||
    typeof replyTo.summary !== "string"
  ) {
    throw new ClientDataRequestError("消息引用信息响应格式不正确")
  }

  return {
    id: replyTo.id,
    sender: {
      id: senderId,
      name: replyTo.sender.name ?? "",
      type: senderType,
    },
    seq: replyTo.seq,
    summary: replyTo.summary,
  }
}

export function normalizeMessageChoiceState(
  value: import("./types").MessageChoiceStateResponse | null | undefined
): ClientMessageChoiceState {
  // Older servers encoded an unanswered choice's empty option list as null.
  // Treat that representation as an empty array during rolling upgrades.
  const myOptionIds = value?.my_option_ids === null ? [] : value?.my_option_ids
  if (
    !value ||
    !Number.isSafeInteger(value.response_count) ||
    (value.response_count ?? -1) < 0 ||
    !Array.isArray(myOptionIds) ||
    !myOptionIds.every((id) => typeof id === "string" && id !== "") ||
    !Array.isArray(value.options)
  ) {
    throw new ClientDataRequestError("选择消息状态响应格式不正确")
  }
  const options = value.options.map((option) => {
    if (
      typeof option?.id !== "string" ||
      option.id === "" ||
      !Number.isSafeInteger(option.response_count) ||
      (option.response_count ?? -1) < 0
    ) {
      throw new ClientDataRequestError("选择消息状态响应格式不正确")
    }
    return { id: option.id, responseCount: option.response_count! }
  })
  return {
    myOptionIds: [...myOptionIds],
    options,
    responseCount: value.response_count!,
  }
}

export function normalizeTemporaryFileReadURL(
  item: TemporaryFileReadURLResponse
): TemporaryFileReadURL {
  if (!item.file_id || !item.url || !item.expires_at) {
    throw new ClientDataRequestError("文件下载地址响应格式不正确")
  }

  return {
    expiresAt: item.expires_at,
    fileId: item.file_id,
    url: item.url,
  }
}

export function isTemporaryFileReadURLFresh(
  item: TemporaryFileReadURL,
  now: number
) {
  const expiresAt = Date.parse(item.expiresAt)

  return (
    Number.isFinite(expiresAt) &&
    expiresAt - temporaryFileReadURLCacheSafetyWindowMs > now
  )
}

function normalizeMessageSenderType(type: string | undefined) {
  if (type === "app" || type === "system") {
    return type
  }

  return "user"
}

export function normalizeMessagePage(
  page: MessagePageResponse | undefined
): ClientMessagePage {
  if (
    !page ||
    typeof page.limit !== "number" ||
    typeof page.oldest_seq !== "number" ||
    typeof page.newest_seq !== "number"
  ) {
    throw new ClientDataRequestError("消息列表响应格式不正确")
  }

  return {
    hasMoreAfter: Boolean(page.has_more_after),
    hasMoreBefore: Boolean(page.has_more_before),
    limit: page.limit,
    newestSeq: page.newest_seq,
    oldestSeq: page.oldest_seq,
  }
}
