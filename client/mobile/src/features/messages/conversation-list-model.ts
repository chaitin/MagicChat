import type {
  ClientContacts,
  ClientConversation,
  ClientMessage,
} from "@/core/models"
import { flattenVisibleConversations } from "@/domain/conversations/conversation-order"
import { getContactDisplayName } from "@/domain/contacts/contact-display"
import { createActivityTimeFormatter } from "@/domain/time/activity-time"
import type { MessageMentionLabelResolver } from "@/domain/messages/message-mentions"
import { formatClientMessageBodySummary } from "@/domain/messages/message-presenter"
import { conversationPreview, type ConversationPreview } from "../../../../shared/conversation-preview"

export type ConversationListItemModel = {
  conversation: ClientConversation
  description: string
  lastMessageTime: string
  nested: boolean
  pinnedBackground: boolean
  unreadAlertLabel: ConversationPreview["alertLabel"]
}

export function buildConversationListItems({
  activeConversationId,
  contacts,
  conversations,
  currentUserId,
  keyword,
  latestMessages = new Map(),
  now = new Date(),
}: {
  activeConversationId?: string
  contacts: ClientContacts
  conversations: ClientConversation[]
  currentUserId: string
  keyword: string
  latestMessages?: ReadonlyMap<string, ClientMessage>
  now?: Date
}): ConversationListItemModel[] {
  const labels = createMentionLabels(contacts, conversations)
  const normalizedKeyword = keyword.trim().toLocaleLowerCase()
  const rows = getConversationListRows({
    activeConversationId,
    conversations,
    now: now.getTime(),
  })

  const formatTime = createActivityTimeFormatter(now)
  const items = rows.map(({ conversation, nested, pinnedBackground }) => {
    const preview = formatConversationDescription(
      conversation,
      latestMessages.get(conversation.id),
      labels,
      currentUserId,
      conversation.id === activeConversationId
    )

    return {
      conversation,
      description: preview.description,
      lastMessageTime: formatTime(conversation.lastMessageAt ?? conversation.createdAt),
      nested,
      pinnedBackground,
      unreadAlertLabel: preview.alertLabel,
    }
  })

  if (!normalizedKeyword) {
    return items
  }

  const includedIds = new Set(
    items
      .filter(
        ({ conversation, description }) =>
          conversation.name.toLocaleLowerCase().includes(normalizedKeyword) ||
          description.toLocaleLowerCase().includes(normalizedKeyword)
      )
      .map(({ conversation }) => conversation.id)
  )

  for (const item of items) {
    if (item.nested && includedIds.has(item.conversation.id)) {
      const parentId = item.conversation.topic?.parentConversationId
      if (parentId) includedIds.add(parentId)
    }
  }

  return items.filter(({ conversation }) => includedIds.has(conversation.id))
}

export function getConversationListRows({
  activeConversationId,
  conversations,
  now,
}: {
  activeConversationId?: string
  conversations: ClientConversation[]
  now: number
}) {
  const orderedConversations = flattenVisibleConversations(conversations, {
    activeConversationId,
    now,
  })
  const parentById = new Map(
    orderedConversations
      .filter((conversation) => conversation.type !== "topic")
      .map((conversation) => [conversation.id, conversation])
  )
  const topicsByParentId = new Map<string, ClientConversation[]>()

  for (const conversation of orderedConversations) {
    if (conversation.type !== "topic") {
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

  const rows: {
    conversation: ClientConversation
    nested: boolean
    pinnedBackground: boolean
  }[] = []
  for (const conversation of orderedConversations) {
    if (conversation.type === "topic") {
      continue
    }

    const pinnedBackground = conversation.pinned
    rows.push({ conversation, nested: false, pinnedBackground })
    rows.push(
      ...(topicsByParentId.get(conversation.id) ?? []).map((topic) => ({
        conversation: topic,
        nested: true,
        pinnedBackground,
      }))
    )
  }

  return rows
}

export function findLatestUnreadConversationIndex(
  items: ConversationListItemModel[]
) {
  let latestIndex = -1
  let latestActivityAt = Number.NEGATIVE_INFINITY

  items.forEach((item, index) => {
    if (item.conversation.unreadCount <= 0) return

    const activityAt = Date.parse(
      item.conversation.lastMessageAt ?? item.conversation.createdAt
    )
    if (Number.isNaN(activityAt) || activityAt <= latestActivityAt) return

    latestIndex = index
    latestActivityAt = activityAt
  })

  return latestIndex
}

export function formatUnreadCount(count: number) {
  return count > 99 ? "99+" : String(count)
}

function createMentionLabels(
  contacts: ClientContacts,
  conversations: ClientConversation[]
) {
  const appLabels = new Map(
    contacts.apps.map((app) => [app.id.toLowerCase(), app.name] as const)
  )
  const userLabels = new Map(
    contacts.users.map(
      (user) =>
        [user.id.toLowerCase(), getContactDisplayName(user)] as const
    )
  )

  for (const conversation of conversations) {
    for (const member of conversation.members ?? []) {
      const labels = member.type === "app" ? appLabels : userLabels

      if (!labels.has(member.id.toLowerCase())) {
        labels.set(
          member.id.toLowerCase(),
          member.nickname.trim() || member.name.trim()
        )
      }
    }
  }

  return { appLabels, userLabels }
}

function formatConversationDescription(
  conversation: ClientConversation,
  message: ClientMessage | undefined,
  labels: {
    appLabels: ReadonlyMap<string, string>
    userLabels: ReadonlyMap<string, string>
  },
  currentUserId: string,
  selected: boolean
) {
  const resolveMentionLabel: MessageMentionLabelResolver = ({ id, type }) => {
    if (type === "all") return undefined
    return type === "app"
      ? labels.appLabels.get(id.toLowerCase())
      : labels.userLabels.get(id.toLowerCase())
  }

  const revoked = message?.body.type === "revoked" || !!message?.revokedAt
  const sender = revoked || message?.body.type === "system_event"
    ? null
    : conversation.lastMessageSender ?? message?.sender
  const name = sender && sender.type !== "system"
    ? resolveMentionLabel({ type: sender.type, id: sender.id })
    : undefined
  const summary = revoked
    ? "该消息已被撤回"
    : conversation.lastMessageSummary ||
      (message ? formatClientMessageBodySummary(message.body, resolveMentionLabel) : "")
  return conversationPreview(
    { ...conversation, lastMessageSummary: summary, lastMessageSender: sender },
    currentUserId,
    { selected, profile: { name } }
  )
}
