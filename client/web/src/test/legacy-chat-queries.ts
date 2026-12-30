// 只保留旧协议契约样例，生产端使用 SDK 的话题、历史附件和表情查询。
import {
  ClientDataRequestError,
  createRequestError,
  readJson,
} from "@/lib/client-api/core"
import {
  normalizeConversation,
  normalizeTopicDetail,
  normalizeMessageReactionUsers,
  type ClientDataFetch,
  type ClientDataSuccessEnvelope,
  type ClientDataErrorEnvelope,
  type CreateTopicResponse,
  type TopicDetailResponse,
  type ListConversationTopicsResponse,
  type ClientConversationTopicListStatus,
  type ClientConversationTopicsPage,
  type ClientTopicDetail,
  type ListConversationAttachmentsResponse,
  type ListMessageReactionUsersResponse,
  type ClientConversationAttachmentsPage,
  type ClientMessageReactionUser,
} from "@/lib/client-data-api"

export async function createConversationTopic(
  conversationId: string,
  messageId: string,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/topic`,
    { credentials: "include", method: "POST" }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateTopicResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "创建话题失败")
  }
  const data = (payload as ClientDataSuccessEnvelope<CreateTopicResponse>)?.data
  if (!data?.conversation) {
    throw new ClientDataRequestError("创建话题响应格式不正确")
  }
  return {
    conversation: normalizeConversation(data.conversation),
    created: Boolean(data.created),
  }
}

export async function listConversationTopics(
  conversationId: string,
  options: {
    cursor?: string
    limit?: number
    status?: ClientConversationTopicListStatus
  } = {},
  fetcher: ClientDataFetch = fetch
): Promise<ClientConversationTopicsPage> {
  const query = new URLSearchParams()
  const cursor = options.cursor?.trim()
  if (cursor) query.set("cursor", cursor)
  if (options.limit !== undefined) query.set("limit", String(options.limit))
  if (options.status && options.status !== "all") {
    query.set("status", options.status)
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : ""
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/topics${suffix}`,
    { credentials: "include", method: "GET" }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListConversationTopicsResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载话题列表失败")
  }
  const data = (
    payload as
      ClientDataSuccessEnvelope<ListConversationTopicsResponse> | undefined
  )?.data
  if (
    !Array.isArray(data?.topics) ||
    (data.next_cursor !== undefined &&
      data.next_cursor !== null &&
      typeof data.next_cursor !== "string")
  ) {
    throw new ClientDataRequestError("话题列表响应格式不正确")
  }
  const topics = data.topics.map(normalizeConversation)
  if (topics.some((topic) => topic.type !== "topic")) {
    throw new ClientDataRequestError("话题列表响应格式不正确")
  }
  return {
    nextCursor: data.next_cursor?.trim() || null,
    topics,
  }
}

export async function getConversationTopic(
  conversationId: string,
  fetcher: ClientDataFetch = fetch
): Promise<ClientTopicDetail> {
  const response = await fetcher(
    `/api/client/conversations/topics/${encodeURIComponent(conversationId)}`,
    { credentials: "include", method: "GET" }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<TopicDetailResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载话题失败")
  }
  return normalizeTopicDetail(
    (payload as ClientDataSuccessEnvelope<TopicDetailResponse>)?.data
  )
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
