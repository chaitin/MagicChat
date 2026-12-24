import type { ClientConversation } from "@/core/models"
import { normalizeClientMessage } from "@/data/messages/message-normalizer"
import type { SDKClient } from "@/adapters/sdk/contracts"
import { sdkConversationCard } from "@/features/messages/sdk-conversation-model"

type Client = SDKClient
export type TopicAPI = {
  topics: Pick<Client["topics"], "get" | "participate" | "create">
  conversations: Pick<Client["conversations"], "get">
}

export async function archiveTopic(
  api: Pick<Client["topics"], "get" | "archive">,
  card: ClientConversation,
  live: () => boolean,
) {
  const { topic, id } = card
  if (!live() || card.type !== "topic" || !topic || topic.archived) return false
  const detail = await api.get(id)
  if (!live()) return false
  const meta = detail.conversation.topic
  if (
    !detail.canArchive ||
    detail.conversation.id !== id ||
    meta.archived ||
    meta.source_message_id !== topic.sourceMessageId ||
    meta.parent_conversation_id !== topic.parentConversationId
  )
    throw Error("archive_denied")
  const receipt = await api.archive(id)
  const result = receipt.conversation as { id?: string; topic?: { archived?: boolean } } | undefined
  if (result?.id !== id || result.topic?.archived !== true) throw Error("archive_unconfirmed")
  return true
}

export function topicSource(
  raw: Record<string, unknown> | null | undefined,
  topic: ClientConversation["topic"],
) {
  if (
    !topic ||
    !raw ||
    raw.id !== topic.sourceMessageId ||
    raw.conversation_id !== topic.parentConversationId ||
    raw.seq !== topic.sourceMessageSeq ||
    raw.revoked_at
  )
    return
  try {
    return normalizeClientMessage({ ...raw, virtual_type: "topic_source", topic: undefined, reactions: [] })
  } catch {
    return undefined
  }
}

export async function readTopic(
  api: TopicAPI,
  parentId: string,
  sourceId: string,
  id: string,
  refresh = true,
) {
  const row = await api.conversations.get(id, { refresh })
  if (
    !row ||
    row.id !== id ||
    row.type !== "topic" ||
    row.parentId !== parentId ||
    row.source_message_id !== sourceId
  )
    throw Error("invalid_topic")
  const parent = await api.conversations.get(parentId)
  if (!parent || parent.id !== parentId || parent.type === "topic" || parent.hidden)
    throw Error("invalid_parent")
  return sdkConversationCard(row, parent)
}

export async function createTopic(api: TopicAPI, parentId: string, sourceId: string, live: () => boolean) {
  if (!live()) return
  const result = await api.topics.create(parentId, sourceId)
  if (!live()) return
  const id = (result.conversation as { id?: unknown })?.id
  if (typeof id !== "string" || !id) throw Error("invalid_topic")
  return readTopic(api, parentId, sourceId, id)
}

// 仅在用户明确选择参与后检查最新权限。读取话题、定位和创建回执都不代替参与命令。
export async function participateTopic(api: TopicAPI, card: ClientConversation, live: () => boolean) {
  const { id, topic } = card
  if (!live() || !topic || topic.archived || card.type !== "topic") return
  const detail = await api.topics.get(id)
  if (!live()) return
  const meta = detail.conversation.topic
  if (
    detail.conversation.id !== id ||
    meta.parent_conversation_id !== topic.parentConversationId ||
    meta.source_message_id !== topic.sourceMessageId ||
    meta.archived ||
    !detail.conversation.can_send
  )
    throw Error("invalid_topic")
  if (!meta.participating) {
    if (!detail.canParticipate) throw Error("forbidden")
    await api.topics.participate(id)
  }
  if (!live()) return
  const updated = await readTopic(api, topic.parentConversationId, topic.sourceMessageId, id)
  if (!updated.topic?.participating) throw Error("sync_pending")
  return updated
}
