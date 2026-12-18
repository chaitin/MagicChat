import { ClientDataRequestError, createRequestError, readJson } from "./core"
import type {
  ClientDataFetch,
  ClientDataSuccessEnvelope,
  ClientDataErrorEnvelope,
  ListConversationAttachmentsResponse,
  MessageCreatedEventPayloadResponse,
  ListMessageReactionUsersResponse,
  SetMessageReactionResponse,
  ConversationRemovedEventPayloadResponse,
  SubmitChoiceResponseResponse,
  ReadTemporaryFileURLsResponse,
  ClientMessageBody,
  ClientMessage,
  ClientConversationAttachmentsPage,
  TemporaryFileReadURL,
  MessageReactionSnapshot,
  ClientMessageReactionUser,
  SubmitChoiceResponseResult,
} from "./types"
import {
  isTemporaryFileReadURLFresh,
  normalizeMessage,
  normalizeMessageReactions,
  normalizeMessageReactionUsers,
  normalizeMessageChoiceState,
  normalizeTemporaryFileReadURL,
} from "./message-normalizers"

const temporaryFileReadURLCache = new Map<string, TemporaryFileReadURL>()

export function normalizeChoiceResponse(
  data: SubmitChoiceResponseResponse | undefined,
  conversationId: string,
  messageId: string
): SubmitChoiceResponseResult {
  if (
    data?.conversation_id !== conversationId ||
    data.message_id !== messageId ||
    typeof data.created !== "boolean" ||
    !data.response?.id ||
    !data.response.created_at ||
    !data.response.user_id ||
    !Array.isArray(data.response.option_ids)
  ) {
    throw new ClientDataRequestError("提交选择响应格式不正确")
  }
  return {
    choice: normalizeMessageChoiceState(data.choice),
    conversationId,
    created: data.created,
    messageId,
    response: {
      createdAt: data.response.created_at,
      id: data.response.id,
      optionIds: [...data.response.option_ids],
      userId: data.response.user_id,
    },
  }
}

export function normalizeReactionResponse(
  data: SetMessageReactionResponse | undefined
): MessageReactionSnapshot {
  if (
    !data?.conversation_id ||
    !data.message_id ||
    !Number.isSafeInteger(data.reaction_version) ||
    (data.reaction_version ?? -1) < 0
  ) {
    throw new ClientDataRequestError("消息表情响应格式不正确")
  }
  return {
    conversationId: data.conversation_id,
    messageId: data.message_id,
    reactionVersion: data.reaction_version!,
    reactions: normalizeMessageReactions(data.reactions),
  }
}

export async function listConversationMessageReactionUsers(
  conversationId: string,
  messageId: string,
  text: string,
  fetcher: ClientDataFetch = fetch
): Promise<ClientMessageReactionUser[]> {
  const searchParams = new URLSearchParams({ text })
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions/users?${searchParams.toString()}`,
    { credentials: "include", method: "GET" }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListMessageReactionUsersResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载表情参与者失败")
  }
  const data = (
    payload as
      ClientDataSuccessEnvelope<ListMessageReactionUsersResponse> | undefined
  )?.data
  if (
    data?.conversation_id !== conversationId ||
    data.message_id !== messageId ||
    data.text !== text
  ) {
    throw new ClientDataRequestError("消息表情参与者响应格式不正确")
  }
  return normalizeMessageReactionUsers(data.users)
}

export async function listConversationAttachments(
  conversationId: string,
  options: { cursor?: string; limit?: number } = {},
  fetcher: ClientDataFetch = fetch
): Promise<ClientConversationAttachmentsPage> {
  const searchParams = new URLSearchParams()
  const cursor = options.cursor?.trim()
  if (cursor) searchParams.set("cursor", cursor)
  if (options.limit !== undefined) {
    searchParams.set("limit", String(options.limit))
  }
  const suffix = searchParams.size > 0 ? `?${searchParams.toString()}` : ""
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/attachments${suffix}`,
    { credentials: "include", method: "GET" }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListConversationAttachmentsResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载历史附件失败")
  }
  const data = (
    payload as
      ClientDataSuccessEnvelope<ListConversationAttachmentsResponse> | undefined
  )?.data
  if (
    !Array.isArray(data?.attachments) ||
    (data.next_cursor !== undefined &&
      data.next_cursor !== null &&
      typeof data.next_cursor !== "string")
  ) {
    throw new ClientDataRequestError("历史附件响应格式不正确")
  }
  const attachments = data.attachments.map((attachment) => {
    if (
      !attachment?.created_at ||
      !attachment.file_id ||
      !attachment.message_id ||
      !attachment.name ||
      typeof attachment.seq !== "number" ||
      attachment.seq < 1 ||
      typeof attachment.size_bytes !== "number" ||
      attachment.size_bytes < 0
    ) {
      throw new ClientDataRequestError("历史附件响应格式不正确")
    }
    return {
      createdAt: attachment.created_at,
      file: {
        fileId: attachment.file_id,
        name: attachment.name,
        sizeBytes: attachment.size_bytes,
        type: "file" as const,
      },
      messageId: attachment.message_id,
      seq: attachment.seq,
    }
  })
  return {
    attachments,
    nextCursor: data.next_cursor?.trim() || null,
  }
}

export function invalidateTemporaryFileReadURLCache(fileIds: string[]) {
  for (const fileId of fileIds) temporaryFileReadURLCache.delete(fileId)
}

export async function readTemporaryFileURLs(
  fileIds: string[],
  fetcher: ClientDataFetch = fetch
): Promise<TemporaryFileReadURL[]> {
  if (fileIds.length === 0) {
    return []
  }

  const now = Date.now()
  const urlsByID = new Map<string, TemporaryFileReadURL>()
  const missingFileIDs: string[] = []

  for (const fileId of new Set(fileIds)) {
    const cachedURL = temporaryFileReadURLCache.get(fileId)

    if (cachedURL && isTemporaryFileReadURLFresh(cachedURL, now)) {
      urlsByID.set(fileId, cachedURL)
      continue
    }

    temporaryFileReadURLCache.delete(fileId)
    missingFileIDs.push(fileId)
  }

  if (missingFileIDs.length === 0) {
    return fileIds.map((fileId) => urlsByID.get(fileId)).filter(isDefined)
  }

  const response = await fetcher("/api/client/temporary-files/read-urls", {
    body: JSON.stringify({
      file_ids: missingFileIDs,
    }),
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
  })
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ReadTemporaryFileURLsResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "获取文件下载地址失败")
  }

  const urls = (
    payload as
      ClientDataSuccessEnvelope<ReadTemporaryFileURLsResponse> | undefined
  )?.data?.urls

  if (!Array.isArray(urls)) {
    throw new ClientDataRequestError("文件下载地址响应格式不正确")
  }

  for (const url of urls.map(normalizeTemporaryFileReadURL)) {
    temporaryFileReadURLCache.set(url.fileId, url)
    urlsByID.set(url.fileId, url)
  }

  const orderedURLs = fileIds.map((fileId) => urlsByID.get(fileId))
  if (orderedURLs.some((url) => !url)) {
    throw new ClientDataRequestError("文件下载地址响应格式不正确")
  }

  return orderedURLs.filter(isDefined)
}

export function normalizeMessageCreatedEventPayload(
  payload: unknown
): ClientMessage {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("消息推送格式不正确")
  }

  return normalizeMessage(
    (payload as MessageCreatedEventPayloadResponse).message
  )
}

export function normalizeMessageCreatedEventNotificationMuted(
  payload: unknown
) {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("消息推送格式不正确")
  }

  return Boolean(
    (payload as MessageCreatedEventPayloadResponse).notification_muted
  )
}

export function normalizeConversationRemovedEventPayload(payload: unknown) {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("会话移除推送格式不正确")
  }

  const conversationId = (payload as ConversationRemovedEventPayloadResponse)
    .conversation_id
  if (typeof conversationId !== "string" || conversationId.trim() === "") {
    throw new ClientDataRequestError("会话移除推送格式不正确")
  }

  return {
    conversationId,
  }
}

export function formatClientMessageBodySummary(body: ClientMessageBody) {
  if (body.type === "text") {
    return body.content
  }

  if (body.type === "markdown") {
    return formatMarkdownMessageSummary(body.content)
  }

  if (body.type === "choice") {
    const content =
      body.contentType === "markdown"
        ? formatMarkdownMessageSummary(body.content)
        : body.content
    return `[选择] ${content}`
  }

  if (body.type === "link") {
    return `[链接] ${body.title}`
  }

  if (body.type === "card") {
    return `[卡片] ${body.title}`
  }

  if (body.type === "chart") {
    return `[图表] ${body.title}`
  }

  if (body.type === "file") {
    return `[文件] ${body.name}`
  }

  if (body.type === "image") {
    if (!body.caption) {
      return "[图片]"
    }
    const caption =
      body.captionType === "markdown"
        ? formatMarkdownMessageSummary(body.caption)
        : body.caption
    return caption ? `[图片] ${caption}` : "[图片]"
  }

  if (body.type === "video") {
    if (!body.caption) {
      return "[视频]"
    }
    const caption =
      body.captionType === "markdown"
        ? formatMarkdownMessageSummary(body.caption)
        : body.caption
    return caption ? `[视频] ${caption}` : "[视频]"
  }

  if (body.type === "voice") {
    return body.transcript ? `[语音] ${body.transcript}` : "[语音]"
  }

  if (body.type === "forward_bundle") {
    const preview = truncateForwardBundleSummary(body.items[0]?.summary ?? "")
    return `[聊天记录] ${body.itemCount} 条 - ${preview || "消息"}`
  }

  if (body.type === "revoked") {
    return "该消息已被撤回"
  }

  if (body.type === "unsupported") {
    return "暂不支持查看该消息"
  }

  if (body.event === "message_revoked") {
    return `${body.actor.displayName} 撤回了一条消息`
  }

  if (body.event === "friendship_created") {
    return "你们已成为好友，现在可以开始聊天了"
  }

  if (body.event === "topic_closed") {
    return `${body.actor.displayName} 已将话题关闭`
  }

  if (body.event === "group_avatar_updated") {
    return `${body.actor.displayName} 修改了群头像`
  }

  if (body.event === "group_visibility_changed") {
    if (body.visibility === "public") {
      return `${body.actor.displayName} 将当前群设置为公开群`
    }

    return `${body.actor.displayName} 将当前群设为私有群`
  }

  if (body.event === "group_member_joined") {
    return `${body.actor.displayName} 加入群聊`
  }

  if (body.event === "group_member_left") {
    return `${body.actor.displayName} 已退出群聊`
  }

  if (body.event === "group_member_removed") {
    return `${body.actor.displayName} 已将 ${body.target.displayName} 移出群聊`
  }

  if (body.event === "group_member_role_updated") {
    return body.role === "admin"
      ? `${body.actor.displayName} 将 ${body.target.displayName} 设为管理员`
      : `${body.actor.displayName} 取消了 ${body.target.displayName} 的管理员`
  }

  if (body.event === "group_name_updated") {
    return `${body.actor.displayName} 修改群聊名称为 ${body.name}`
  }

  if (body.event === "group_announcement_updated") {
    return body.announcement
      ? `${body.actor.displayName} 更新了群公告`
      : `${body.actor.displayName} 清空了群公告`
  }

  return `${body.inviter.displayName} 邀请 ${body.invitees
    .map((invitee) => invitee.displayName)
    .join("、")} 加入群聊`
}

function truncateForwardBundleSummary(content: string) {
  const characters = Array.from(content.trim())
  if (characters.length <= 100) {
    return characters.join("")
  }

  return `${characters.slice(0, 100).join("").trim()}…`
}

function formatMarkdownMessageSummary(content: string) {
  return content
    .replace(/```[\s\S]*?```/g, (block) =>
      block
        .replace(/^```[^\n]*\n?/, "")
        .replace(/```$/, "")
        .trim()
    )
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
}

export function isClientMessageInitiatedByUser(
  message: ClientMessage,
  userId: string
) {
  if (message.sender.type === "user") {
    return message.sender.id === userId
  }

  if (message.body.type !== "system_event") {
    return false
  }

  if (message.body.event === "friendship_created") {
    return false
  }

  if (message.body.event === "group_avatar_updated") {
    return message.body.actor.id === userId
  }

  if (
    message.body.event === "group_visibility_changed" ||
    message.body.event === "group_member_joined" ||
    message.body.event === "group_member_left" ||
    message.body.event === "group_member_removed" ||
    message.body.event === "group_member_role_updated" ||
    message.body.event === "group_name_updated" ||
    message.body.event === "group_announcement_updated" ||
    message.body.event === "message_revoked" ||
    message.body.event === "topic_closed"
  ) {
    return message.body.actor.id === userId
  }

  return message.body.inviter.id === userId
}

function isDefined<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
