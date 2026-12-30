import type { ClientConversation } from "@/lib/client-data-api"
import {
  isConversationTopicVisibleInList,
  orderConversations,
} from "@/lib/client-data-state"

export const conversationFilterOptions = [
  { label: "全部", value: "all" },
  { label: "未读", value: "unread" },
  { label: "单聊", value: "direct" },
  { label: "群聊", value: "group" },
] as const

export type ConversationFilter =
  (typeof conversationFilterOptions)[number]["value"]

type ConversationListRow = {
  conversation: ClientConversation
  nested: boolean
}

export function getConversationListRows({
  activeConversationId,
  conversations,
  filter,
  now,
}: {
  activeConversationId: string
  conversations: ClientConversation[]
  filter: ConversationFilter
  now: number
}): ConversationListRow[] {
  const orderedConversations = orderConversations(conversations, now)
  const parentById = new Map(
    orderedConversations
      .filter((conversation) => conversation.type !== "topic")
      .map((conversation) => [conversation.id, conversation])
  )
  const topicsByParentId = new Map<string, ClientConversation[]>()
  for (const conversation of orderedConversations) {
    if (
      conversation.type !== "topic" ||
      !isConversationTopicVisibleInList(conversation, {
        activeConversationId,
        now,
      })
    ) {
      continue
    }
    const parentId = conversation.topic?.parentConversationId
    if (!parentId || !parentById.has(parentId)) {
      continue
    }
    const topics = topicsByParentId.get(parentId) ?? []
    topics.push(conversation)
    topicsByParentId.set(parentId, topics)
  }

  const rows: ConversationListRow[] = []
  for (const conversation of orderedConversations) {
    if (conversation.type === "topic") {
      continue
    }
    const topics = topicsByParentId.get(conversation.id) ?? []
    if (filter === "unread") {
      const unreadTopics = topics.filter(hasUnreadMessages)
      if (!hasUnreadMessages(conversation) && unreadTopics.length === 0) {
        continue
      }
      rows.push({ conversation, nested: false })
      rows.push(
        ...unreadTopics.map((topic) => ({ conversation: topic, nested: true }))
      )
      continue
    }
    const matchesFilter =
      filter === "all" ||
      conversation.type === filter ||
      (filter === "direct" && conversation.type === "app")
    if (!matchesFilter) {
      continue
    }
    rows.push({ conversation, nested: false })
    rows.push(...topics.map((topic) => ({ conversation: topic, nested: true })))
  }
  return rows
}

function hasUnreadMessages(conversation: ClientConversation) {
  return (
    conversation.unreadCount > 0 ||
    conversation.lastMessageSeq > conversation.lastReadSeq
  )
}
export function getEmptyConversationFilterMessage(filter: ConversationFilter) {
  const label = conversationFilterOptions.find(
    (option) => option.value === filter
  )?.label

  return filter === "all" ? "暂无会话" : `暂无${label ?? "会话"}`
}
