// 旧版消息互动的协议及状态兼容测试，不参与生产构建。
import {
  ClientDataRequestError,
  createRequestError,
  readJson,
} from "@/lib/client-api/core"
import {
  normalizeChoiceResponse,
  normalizeReactionResponse,
  normalizeMessageChoiceState,
  normalizeMessageReactions,
  normalizeMessageReactionUsers,
  type ClientDataFetch,
  type ClientDataErrorEnvelope,
  type ClientDataSuccessEnvelope,
  type SubmitChoiceResponseResult,
  type SubmitChoiceResponseResponse,
  type MessageChoiceSnapshot,
  type ListChoiceSnapshotsResponse,
  type SetMessageReactionInput,
  type MessageReactionSnapshot,
  type SetMessageReactionResponse,
  type ListMessageReactionSnapshotsResponse,
  type MessageReactionsUpdatedEvent,
  type MessageReactionsUpdatedEventPayloadResponse,
  type ConversationMemberChoiceReceivedEventPayloadResponse,
  type MessageChoiceUpdatedEvent,
  type MessageChoiceUpdatedEventPayloadResponse,
  type ClientMessage,
  type ClientMessageChoiceState,
} from "@/lib/client-data-api"
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
export async function submitConversationMessageChoiceResponse(
  conversationId: string,
  messageId: string,
  optionIds: string[],
  fetcher: ClientDataFetch = fetch
): Promise<SubmitChoiceResponseResult> {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/choice-response`,
    {
      body: JSON.stringify({ option_ids: optionIds }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "PUT",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<SubmitChoiceResponseResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "提交选择失败")
  }
  const data = (
    payload as
      ClientDataSuccessEnvelope<SubmitChoiceResponseResponse> | undefined
  )?.data
  return normalizeChoiceResponse(data, conversationId, messageId)
}

export async function listConversationMessageChoiceSnapshots(
  conversationId: string,
  messageIds: string[],
  fetcher: ClientDataFetch = fetch
): Promise<MessageChoiceSnapshot[]> {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/choices/query`,
    {
      body: JSON.stringify({ message_ids: messageIds }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListChoiceSnapshotsResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "同步选择状态失败")
  }
  const data = (
    payload as
      ClientDataSuccessEnvelope<ListChoiceSnapshotsResponse> | undefined
  )?.data
  if (
    data?.conversation_id !== conversationId ||
    !Array.isArray(data.snapshots)
  ) {
    throw new ClientDataRequestError("选择状态快照响应格式不正确")
  }
  const snapshots = data.snapshots.map((snapshot) => {
    if (
      !snapshot?.message_id ||
      (snapshot.status !== "active" &&
        snapshot.status !== "deleted" &&
        snapshot.status !== "revoked") ||
      (snapshot.status === "active" && !snapshot.choice)
    ) {
      throw new ClientDataRequestError("选择状态快照响应格式不正确")
    }
    return {
      choice:
        snapshot.status === "active"
          ? normalizeMessageChoiceState(snapshot.choice)
          : null,
      conversationId,
      messageId: snapshot.message_id,
      status: snapshot.status,
    }
  })
  const requestedMessageIds = [...new Set(messageIds)]
  if (
    snapshots.length !== requestedMessageIds.length ||
    snapshots.some(
      (snapshot, index) => snapshot.messageId !== requestedMessageIds[index]
    )
  ) {
    throw new ClientDataRequestError("选择状态快照响应格式不正确")
  }
  return snapshots
}

export async function setConversationMessageReaction(
  conversationId: string,
  messageId: string,
  input: SetMessageReactionInput,
  fetcher: ClientDataFetch = fetch
): Promise<MessageReactionSnapshot> {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions`,
    {
      body: JSON.stringify({ reacted: input.reacted, text: input.text }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "PUT",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<SetMessageReactionResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "更新消息表情失败")
  }
  const data = (
    payload as ClientDataSuccessEnvelope<SetMessageReactionResponse> | undefined
  )?.data
  return normalizeReactionResponse(data)
}

export async function listConversationMessageReactionSnapshots(
  conversationId: string,
  messageIds: string[],
  fetcher: ClientDataFetch = fetch
): Promise<MessageReactionSnapshot[]> {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/reactions/query`,
    {
      body: JSON.stringify({ message_ids: messageIds }),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListMessageReactionSnapshotsResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "同步消息表情失败")
  }
  const data = (
    payload as
      | ClientDataSuccessEnvelope<ListMessageReactionSnapshotsResponse>
      | undefined
  )?.data
  if (
    data?.conversation_id !== conversationId ||
    !Array.isArray(data.snapshots)
  ) {
    throw new ClientDataRequestError("消息表情快照响应格式不正确")
  }
  const snapshots = data.snapshots.map((snapshot) => {
    if (
      !snapshot?.message_id ||
      !Number.isSafeInteger(snapshot.reaction_version) ||
      (snapshot.reaction_version ?? -1) < 0
    ) {
      throw new ClientDataRequestError("消息表情快照响应格式不正确")
    }
    return {
      conversationId: data.conversation_id!,
      messageId: snapshot.message_id,
      reactionVersion: snapshot.reaction_version!,
      reactions: normalizeMessageReactions(snapshot.reactions),
    }
  })
  const requestedMessageIds = [...new Set(messageIds)]
  if (
    snapshots.length !== requestedMessageIds.length ||
    snapshots.some(
      (snapshot, index) => snapshot.messageId !== requestedMessageIds[index]
    )
  ) {
    throw new ClientDataRequestError("消息表情快照响应格式不正确")
  }
  return snapshots
}

export function normalizeMessageReactionsUpdatedEventPayload(
  payload: unknown
): MessageReactionsUpdatedEvent {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("消息表情推送格式不正确")
  }
  const value = payload as MessageReactionsUpdatedEventPayloadResponse
  if (
    typeof value.actor_reacted !== "boolean" ||
    typeof value.actor_text !== "string" ||
    !value.actor_text ||
    !(
      (typeof value.actor_user_id === "string" && value.actor_user_id) ||
      (typeof value.actor_app_id === "string" && value.actor_app_id)
    ) ||
    typeof value.conversation_id !== "string" ||
    !value.conversation_id ||
    typeof value.message_id !== "string" ||
    !value.message_id ||
    !Number.isSafeInteger(value.reaction_version) ||
    (value.reaction_version ?? -1) < 0 ||
    !Array.isArray(value.reactions)
  ) {
    throw new ClientDataRequestError("消息表情推送格式不正确")
  }
  const reactions = value.reactions.map((reaction) => {
    if (
      typeof reaction?.text !== "string" ||
      !reaction.text ||
      typeof reaction.count !== "number" ||
      !Number.isInteger(reaction.count) ||
      reaction.count <= 0
    ) {
      throw new ClientDataRequestError("消息表情推送格式不正确")
    }
    return {
      count: reaction.count,
      text: reaction.text,
      users: normalizeMessageReactionUsers(reaction.users),
    }
  })
  return {
    actorReacted: value.actor_reacted,
    actorText: value.actor_text,
    actorUserId:
      typeof value.actor_user_id === "string" ? value.actor_user_id : "",
    ...(typeof value.actor_app_id === "string" && value.actor_app_id
      ? { actorAppId: value.actor_app_id }
      : {}),
    conversationId: value.conversation_id,
    messageId: value.message_id,
    reactionVersion: value.reaction_version!,
    reactions,
  }
}

export function normalizeConversationMemberChoiceReceivedEventPayload(
  payload: unknown
) {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("选择消息提醒推送格式不正确")
  }

  const event = payload as ConversationMemberChoiceReceivedEventPayloadResponse
  if (
    typeof event.conversation_id !== "string" ||
    event.conversation_id.trim() === "" ||
    typeof event.last_choice_seq !== "number"
  ) {
    throw new ClientDataRequestError("选择消息提醒推送格式不正确")
  }

  return {
    conversationId: event.conversation_id,
    lastChoiceSeq: event.last_choice_seq,
  }
}

export function normalizeMessageChoiceUpdatedEventPayload(
  payload: unknown
): MessageChoiceUpdatedEvent {
  if (!isObject(payload)) {
    throw new ClientDataRequestError("选择消息更新推送格式不正确")
  }

  const event = payload as MessageChoiceUpdatedEventPayloadResponse
  if (
    typeof event.conversation_id !== "string" ||
    event.conversation_id.trim() === "" ||
    typeof event.message_id !== "string" ||
    event.message_id.trim() === "" ||
    typeof event.actor_user_id !== "string" ||
    event.actor_user_id.trim() === "" ||
    !Array.isArray(event.actor_option_ids) ||
    !event.actor_option_ids.every(
      (optionId) => typeof optionId === "string" && optionId !== ""
    )
  ) {
    throw new ClientDataRequestError("选择消息更新推送格式不正确")
  }

  return {
    actorOptionIds: [...event.actor_option_ids],
    actorUserId: event.actor_user_id,
    choice: normalizeMessageChoiceState(event.choice),
    conversationId: event.conversation_id,
    messageId: event.message_id,
  }
}

export function applyMessageReactionsUpdate(
  message: ClientMessage,
  event: MessageReactionsUpdatedEvent,
  currentUserId: string
) {
  if (
    message.id !== event.messageId ||
    message.conversationId !== event.conversationId ||
    message.body.type === "revoked" ||
    (message.reactionVersion ?? 0) >= event.reactionVersion ||
    event.reactionVersion > (message.reactionVersion ?? 0) + 1
  ) {
    return message
  }
  const previousByText = new Map(
    (message.reactions ?? []).map((reaction) => [reaction.text, reaction])
  )
  return {
    ...message,
    reactionVersion: event.reactionVersion,
    reactions: event.reactions.map((reaction) => ({
      ...reaction,
      reactedByMe:
        event.actorUserId === currentUserId && event.actorText === reaction.text
          ? event.actorReacted
          : (previousByText.get(reaction.text)?.reactedByMe ?? false),
    })),
  }
}

export function applyMessageReactionSnapshot(
  message: ClientMessage,
  snapshot: {
    conversationId: string
    messageId: string
    reactionVersion: number
    reactions: ClientMessage["reactions"]
  }
) {
  if (
    message.id !== snapshot.messageId ||
    message.conversationId !== snapshot.conversationId ||
    message.body.type === "revoked" ||
    message.reactionVersion > snapshot.reactionVersion
  ) {
    return message
  }
  return {
    ...message,
    reactionVersion: snapshot.reactionVersion,
    reactions: snapshot.reactions,
  }
}

export function applyMessageChoiceState(
  message: ClientMessage,
  choice: ClientMessageChoiceState
) {
  if (
    message.body.type !== "choice" ||
    message.body.options.length !== choice.options.length
  ) {
    return message
  }

  const previous = message.choice
  if (previous) {
    if (previous.responseCount > choice.responseCount) {
      if (previous.myOptionIds.length === 0 && choice.myOptionIds.length > 0) {
        return {
          ...message,
          choice: { ...previous, myOptionIds: choice.myOptionIds },
        }
      }
      return message
    }
    if (
      previous.responseCount === choice.responseCount &&
      previous.myOptionIds.length > 0 &&
      choice.myOptionIds.length === 0
    ) {
      return message
    }
  }

  return { ...message, choice }
}

export function applyMessageChoiceSnapshot(
  message: ClientMessage,
  snapshot: MessageChoiceSnapshot
): ClientMessage | null {
  if (
    message.id !== snapshot.messageId ||
    message.conversationId !== snapshot.conversationId
  ) {
    return message
  }
  if (snapshot.status === "deleted") {
    return null
  }
  if (snapshot.status === "revoked") {
    return {
      ...message,
      body: { type: "revoked" },
      summary: undefined,
      choice: undefined,
      reactions: [],
    }
  }
  if (!snapshot.choice) {
    return message
  }
  return applyMessageChoiceState(message, snapshot.choice)
}

export function mergeLatestCachedMessages(
  currentMessages: Record<string, ClientMessage>,
  preloadedMessages: Record<string, ClientMessage>
) {
  const mergedMessages = { ...currentMessages }
  for (const [conversationId, message] of Object.entries(preloadedMessages)) {
    const currentMessage = currentMessages[conversationId]
    if (
      !currentMessage ||
      message.seq > currentMessage.seq ||
      (message.seq === currentMessage.seq &&
        message.id === currentMessage.id &&
        currentMessage.body.type !== "revoked" &&
        message.body.type === "revoked")
    ) {
      mergedMessages[conversationId] = message
    }
  }
  return mergedMessages
}
