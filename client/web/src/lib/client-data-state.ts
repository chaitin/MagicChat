import {
  ClientDataRequestError,
  formatClientMessageBodySummary,
  type ClientConversation,
  type ClientMessage,
} from "@/lib/client-data-api"
import type { ClientConversationMessageState } from "@/lib/client-data-context"

import { preserveEntityMetadata } from "../../../shared/entity-sync"

export const messagePageLimit = 20
export const conversationMessageRetentionLimit = 300

export const emptyConversationMessageState: ClientConversationMessageState = {
  error: null,
  focus: null,
  loaded: false,
  loading: false,
  loadingAfter: false,
  loadingBefore: false,
  latestKnownSeq: 0,
  messages: [],
  page: null,
  pendingLatestMessageCount: 0,
  sending: false,
  viewMode: "latest",
}

export function getMessageSummary(
  message: Pick<ClientMessage, "body" | "summary">
) {
  if (message.body.type === "revoked") return "该消息已被撤回"
  return message.summary ?? formatClientMessageBodySummary(message.body)
}

export function createConversationMessageState(): ClientConversationMessageState {
  return {
    error: null,
    focus: null,
    loaded: false,
    loading: false,
    loadingAfter: false,
    loadingBefore: false,
    latestKnownSeq: 0,
    messages: [],
    page: null,
    pendingLatestMessageCount: 0,
    sending: false,
    viewMode: "latest",
  }
}

export function mergeBootstrapConversationMessageStates(
  currentStates: Record<string, ClientConversationMessageState>,
  preloadedStates: Record<string, ClientConversationMessageState>,
  accountChanged: boolean
) {
  if (accountChanged) {
    return preloadedStates
  }

  return { ...preloadedStates, ...currentStates }
}

export function compactConversationMessageState(
  state: ClientConversationMessageState,
  limit = conversationMessageRetentionLimit
): ClientConversationMessageState {
  if (state.messages.length <= limit) {
    return state
  }

  const messages = state.messages.slice(-limit)
  const firstMessage = messages[0]
  const lastMessage = messages[messages.length - 1]

  return {
    ...state,
    messages,
    page: {
      hasMoreAfter: state.page?.hasMoreAfter ?? false,
      hasMoreBefore: true,
      limit: state.page?.limit ?? messagePageLimit,
      newestSeq: lastMessage?.seq ?? 0,
      oldestSeq: firstMessage?.seq ?? 0,
    },
  }
}

export function mergeConversationMessages(
  currentMessages: ClientMessage[],
  nextMessages: ClientMessage[]
) {
  if (nextMessages.length === 0) {
    return currentMessages
  }

  const normalizedNextMessages = deduplicateAndSortMessages(nextMessages)
  if (currentMessages.length === 0) {
    return normalizedNextMessages
  }

  const currentMessageIds = new Set<string>()
  let currentMessagesAreSortedAndUnique = true

  for (let index = 0; index < currentMessages.length; index += 1) {
    const message = currentMessages[index]
    if (currentMessageIds.has(message.id)) {
      currentMessagesAreSortedAndUnique = false
      break
    }
    currentMessageIds.add(message.id)

    const previousMessage = currentMessages[index - 1]
    if (previousMessage && compareMessages(previousMessage, message) > 0) {
      currentMessagesAreSortedAndUnique = false
      break
    }
  }

  const currentClientMessageIds = new Set(
    currentMessages.map((message) => message.clientMessageId).filter(Boolean)
  )
  const overlapsCurrentMessages = normalizedNextMessages.some(
    (message) =>
      currentMessageIds.has(message.id) ||
      (message.clientMessageId &&
        currentClientMessageIds.has(message.clientMessageId))
  )

  if (currentMessagesAreSortedAndUnique && !overlapsCurrentMessages) {
    const firstCurrentMessage = currentMessages[0]
    const lastCurrentMessage = currentMessages[currentMessages.length - 1]
    const firstNextMessage = normalizedNextMessages[0]
    const lastNextMessage =
      normalizedNextMessages[normalizedNextMessages.length - 1]

    if (compareMessages(lastCurrentMessage, firstNextMessage) <= 0) {
      return [...currentMessages, ...normalizedNextMessages]
    }

    if (compareMessages(lastNextMessage, firstCurrentMessage) < 0) {
      return [...normalizedNextMessages, ...currentMessages]
    }
  }

  return deduplicateAndSortMessages([
    ...currentMessages,
    ...normalizedNextMessages,
  ])
}

function deduplicateAndSortMessages(messages: ClientMessage[]) {
  const messagesById = new Map<string, ClientMessage>()
  const idByClientMessageId = new Map<string, string>()

  for (const message of messages) {
    const optimisticId = message.clientMessageId
      ? idByClientMessageId.get(message.clientMessageId)
      : undefined
    const existing = messagesById.get(optimisticId ?? message.id)
    // A realtime/HTTP persisted message is authoritative. A late failure from
    // the optimistic request must never turn it back into a failed temporary.
    if (existing && !existing.deliveryStatus && message.deliveryStatus) {
      continue
    }
    if (existing?.body.type === "revoked" && message.body.type !== "revoked") continue
    if (optimisticId && optimisticId !== message.id) {
      messagesById.delete(optimisticId)
    }
    let mergedMessage =
      existing?.topic && !message.topic
        ? { ...message, topic: existing.topic }
        : message
    if (existing && existing.conversationId === message.conversationId &&
      preserveMeetingCardBody(existing.body, message.body)) {
      mergedMessage = { ...mergedMessage, body: existing.body }
    }
    // A send confirmation can arrive after a newer realtime reaction update.
    if (
      existing &&
      message.body.type !== "revoked" &&
      existing.reactionVersion > message.reactionVersion
    ) {
      mergedMessage = {
        ...mergedMessage,
        reactionVersion: existing.reactionVersion,
        reactions: existing.reactions,
      }
    }
    messagesById.set(message.id, mergedMessage)
    if (message.clientMessageId) {
      idByClientMessageId.set(message.clientMessageId, message.id)
    }
  }

  return Array.from(messagesById.values()).sort(compareMessages)
}

function compareMessages(messageA: ClientMessage, messageB: ClientMessage) {
  if (messageA.seq !== messageB.seq) {
    return messageA.seq - messageB.seq
  }

  return messageA.createdAt.localeCompare(messageB.createdAt)
}

const builtinAssistantAppId = "00000000-0000-0000-0000-000000000001"
const topicConversationListActivityWindowMs = 30 * 60 * 1000

export function orderConversations(
  conversations: ClientConversation[],
  now = Date.now()
) {
  const parentConversations: ClientConversation[] = []
  const orphanTopics: ClientConversation[] = []
  const topicsByParentId = new Map<string, ClientConversation[]>()
  const parentIds = new Set(
    conversations
      .filter((conversation) => conversation.type !== "topic")
      .map((conversation) => conversation.id)
  )

  for (const conversation of conversations) {
    if (conversation.type !== "topic") {
      parentConversations.push(conversation)
      continue
    }
    const parentId = conversation.topic?.parentConversationId
    if (!parentId || !parentIds.has(parentId)) {
      orphanTopics.push(conversation)
      continue
    }
    const topics = topicsByParentId.get(parentId) ?? []
    topics.push(conversation)
    topicsByParentId.set(parentId, topics)
  }

  parentConversations.sort((left, right) => {
    const leftTopics = getActiveTopicChildren(
      topicsByParentId.get(left.id) ?? [],
      now
    )
    const rightTopics = getActiveTopicChildren(
      topicsByParentId.get(right.id) ?? [],
      now
    )
    return compareConversationGroups(left, leftTopics, right, rightTopics)
  })

  const ordered: ClientConversation[] = []
  for (const parent of parentConversations) {
    ordered.push(parent)
    const topics = topicsByParentId.get(parent.id) ?? []
    topics.sort(compareTopicConversationItems)
    ordered.push(...topics)
  }

  orphanTopics.sort(compareTopicConversationItems)
  ordered.push(...orphanTopics)
  return ordered
}

export function clearConversationRemovalState(
  removedIds: Set<string>,
  removedConversations: Map<string, ClientConversation>
) {
  removedIds.clear()
  removedConversations.clear()
}

export function isLatestConversationSnapshot(
  requestSequence: number,
  latestSequence: number
) {
  return requestSequence === latestSequence
}

export function shouldReplaceConversationSnapshot(
  currentAccountId: string | null,
  nextAccountId: string
) {
  return currentAccountId !== nextAccountId
}

/** Merge a limited server snapshot without treating omitted rows as deletions. */
export function mergeConversationSnapshot(
  current: ClientConversation[],
  snapshot: ClientConversation[],
  removedConversationIds: ReadonlySet<string> = new Set()
) {
  const byId = new Map(
    current
      .filter((conversation) => !removedConversationIds.has(conversation.id))
      .map((conversation) => [conversation.id, conversation])
  )
  for (const incoming of snapshot) {
    if (removedConversationIds.has(incoming.id)) continue
    const previous = byId.get(incoming.id)
    const conversation = preserveEntityMetadata(previous, incoming)
    if (!previous || (previous.lastMessageSeq <= conversation.lastMessageSeq && previous.lastReadSeq <= conversation.lastReadSeq)) {
      byId.set(conversation.id, conversation)
      continue
    }
    const lastMessageSeq = Math.max(previous.lastMessageSeq, conversation.lastMessageSeq)
    const lastReadSeq = Math.max(previous.lastReadSeq, conversation.lastReadSeq)
    byId.set(conversation.id, {
      ...conversation,
      ...(previous.lastMessageSeq > conversation.lastMessageSeq ? {
        lastMessageAt: previous.lastMessageAt,
        lastMessageId: previous.lastMessageId,
        lastMessageSender: previous.lastMessageSender,
        lastMessageSummary: previous.lastMessageSummary,
      } : {}),
      lastMessageSeq,
      lastReadSeq,
      unreadCount: Math.max(0, lastMessageSeq - lastReadSeq),
    })
  }
  return orderConversations(Array.from(byId.values()))
}

export function isConversationTopicVisibleInList(
  conversation: ClientConversation,
  options: { activeConversationId?: string; now?: number } = {}
) {
  if (conversation.type !== "topic") {
    return true
  }
  if (!conversation.topic?.participating || conversation.topic.archived) {
    return false
  }
  if (conversation.id === options.activeConversationId) {
    return true
  }
  if (
    conversation.unreadCount > 0 ||
    conversation.lastMessageSeq > conversation.lastReadSeq
  ) {
    return true
  }

  const activityAt = getConversationActivityTimestamp(conversation)
  return (
    Number.isFinite(activityAt) &&
    activityAt >=
      (options.now ?? Date.now()) - topicConversationListActivityWindowMs
  )
}

export function isBuiltinAssistantConversation(
  conversation: ClientConversation
) {
  return (
    conversation.type === "app" &&
    conversation.members?.some(
      (member) => member.type === "app" && member.id === builtinAssistantAppId
    ) === true &&
    !conversation.members?.some(
      (member) => member.type === "app" && member.id !== builtinAssistantAppId
    )
  )
}

function getConversationActivityTimestamp(conversation: ClientConversation) {
  const timestamp = Date.parse(
    conversation.lastMessageAt ?? conversation.createdAt
  )

  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp
}

function getActiveTopicChildren(topics: ClientConversation[], now: number) {
  return topics.filter((topic) =>
    isConversationTopicVisibleInList(topic, { now })
  )
}

function compareConversationGroups(
  left: ClientConversation,
  leftTopics: ClientConversation[],
  right: ClientConversation,
  rightTopics: ClientConversation[]
) {
  const leftIsBuiltinAssistant = isBuiltinAssistantConversation(left)
  const rightIsBuiltinAssistant = isBuiltinAssistantConversation(right)
  if (leftIsBuiltinAssistant !== rightIsBuiltinAssistant) {
    return leftIsBuiltinAssistant ? -1 : 1
  }

  const leftPinned = Boolean(left.pinned)
  const rightPinned = Boolean(right.pinned)
  if (leftPinned !== rightPinned) {
    return leftPinned ? -1 : 1
  }

  const leftActivity = getConversationGroupActivityTimestamp(left, leftTopics)
  const rightActivity = getConversationGroupActivityTimestamp(
    right,
    rightTopics
  )
  if (leftActivity !== rightActivity) {
    return rightActivity - leftActivity
  }

  return compareConversationIds(left, right)
}

function getConversationGroupActivityTimestamp(
  parent: ClientConversation,
  topics: ClientConversation[]
) {
  return topics.reduce(
    (latest, topic) =>
      Math.max(latest, getConversationActivityTimestamp(topic)),
    getConversationActivityTimestamp(parent)
  )
}

function compareTopicConversationItems(
  left: ClientConversation,
  right: ClientConversation
) {
  const leftActivity = getConversationActivityTimestamp(left)
  const rightActivity = getConversationActivityTimestamp(right)
  if (leftActivity !== rightActivity) {
    return rightActivity - leftActivity
  }

  return compareConversationIds(left, right)
}

function compareConversationIds(
  left: ClientConversation,
  right: ClientConversation
) {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

export function getClientDataErrorMessage(
  error: unknown,
  fallbackMessage: string
) {
  if (error instanceof ClientDataRequestError) {
    return error.message
  }

  return fallbackMessage
}
import { preserveMeetingCardBody } from "../../../shared/meeting-card-state"
