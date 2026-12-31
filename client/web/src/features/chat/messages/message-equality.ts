import { type ClientConversation } from "@/lib/client-data-api"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import type {
  ConversationPanelMentionTarget,
  ConversationPanelMessage,
} from "@/lib/conversation-panel-types"

export type MessageBubbleProps = {
  highlightRequestKey?: number
  message: ConversationPanelMessage
  conversation: ClientConversation
  currentUserId: string
  mentionLabelResolver: MentionLabelResolver
  onInsertMention: (target: ConversationPanelMentionTarget) => void
  onForward?: (message: ConversationPanelMessage) => void
  onCreateTopic?: (message: ConversationPanelMessage) => void
  onMultiSelect?: (message: ConversationPanelMessage) => void
  onReeditRevoked?: (message: ConversationPanelMessage) => void
  onReply?: (message: ConversationPanelMessage) => void
  onLocateReply?: (message: ConversationPanelMessage) => void
  onOpenTopic?: (conversationId: string) => void
  onRevoke?: (message: ConversationPanelMessage) => void
  onSetReaction?: (
    message: ConversationPanelMessage,
    text: string,
    reacted: boolean
  ) => Promise<void>
  onRespondToChoice?: (
    message: ConversationPanelMessage,
    optionIds: string[]
  ) => Promise<void>
  onToggleSelected?: (message: ConversationPanelMessage) => void
  selectable?: boolean
  canReply?: boolean
  selected?: boolean
  selectionMode?: boolean
}

export function areMessageBubblePropsEqual(
  previous: MessageBubbleProps,
  next: MessageBubbleProps
) {
  return (
    previous.conversation.name === next.conversation.name &&
    previous.conversation.type === next.conversation.type &&
    previous.currentUserId === next.currentUserId &&
    previous.highlightRequestKey === next.highlightRequestKey &&
    previous.onForward === next.onForward &&
    previous.onCreateTopic === next.onCreateTopic &&
    previous.onInsertMention === next.onInsertMention &&
    previous.onMultiSelect === next.onMultiSelect &&
    previous.onReeditRevoked === next.onReeditRevoked &&
    previous.onReply === next.onReply &&
    previous.onLocateReply === next.onLocateReply &&
    previous.canReply === next.canReply &&
    previous.onOpenTopic === next.onOpenTopic &&
    previous.onRevoke === next.onRevoke &&
    previous.onSetReaction === next.onSetReaction &&
    previous.onRespondToChoice === next.onRespondToChoice &&
    previous.onToggleSelected === next.onToggleSelected &&
    previous.selectable === next.selectable &&
    previous.selected === next.selected &&
    previous.selectionMode === next.selectionMode &&
    arePanelMessagesEqual(previous.message, next.message) &&
    (previous.mentionLabelResolver === next.mentionLabelResolver ||
      !messageBodyUsesMentionLabels(next.message.body))
  )
}

function arePanelMessagesEqual(
  previous: ConversationPanelMessage,
  next: ConversationPanelMessage
) {
  return (
    previous.id === next.id &&
    previous.author === next.author &&
    previous.avatar === next.avatar &&
    previous.body === next.body &&
    previous.summary === next.summary &&
    JSON.stringify(previous.uiChoice) === JSON.stringify(next.uiChoice) &&
    areMessageChoicesEqual(previous.choice, next.choice) &&
    previous.canRevoke === next.canRevoke &&
    previous.delegatedByName === next.delegatedByName &&
    previous.deliveryStatus === next.deliveryStatus &&
    previous.pendingImageId === next.pendingImageId &&
    previous.retry === next.retry &&
    previous.reactionVersion === next.reactionVersion &&
    previous.role === next.role &&
    previous.senderAppId === next.senderAppId &&
    previous.senderUserId === next.senderUserId &&
    previous.time === next.time &&
    areMessageTopicsEqual(previous.topic, next.topic) &&
    areMentionTargetsEqual(previous.mentionTarget, next.mentionTarget) &&
    areReplyTargetsEqual(previous.replyTo, next.replyTo) &&
    areAppProfilesEqual(previous.senderAppProfile, next.senderAppProfile)
  )
}

function areMessageChoicesEqual(
  previous: ConversationPanelMessage["choice"],
  next: ConversationPanelMessage["choice"]
) {
  if (previous === next) {
    return true
  }
  if (
    !previous ||
    !next ||
    previous.responseCount !== next.responseCount ||
    previous.myOptionIds.length !== next.myOptionIds.length ||
    previous.options.length !== next.options.length
  ) {
    return false
  }
  return (
    previous.myOptionIds.every((id, index) => id === next.myOptionIds[index]) &&
    previous.options.every((option, index) => {
      const nextOption = next.options[index]
      return (
        option.id === nextOption.id &&
        option.responseCount === nextOption.responseCount
      )
    })
  )
}

function areMessageTopicsEqual(
  previous: ConversationPanelMessage["topic"],
  next: ConversationPanelMessage["topic"]
) {
  if (previous === next) {
    return true
  }
  if (
    !previous ||
    !next ||
    previous.archived !== next.archived ||
    previous.conversationId !== next.conversationId ||
    previous.recentReplies.length !== next.recentReplies.length
  ) {
    return false
  }
  return previous.recentReplies.every((reply, index) => {
    const nextReply = next.recentReplies[index]
    return (
      reply.id === nextReply.id &&
      reply.sender?.id === nextReply.sender?.id &&
      reply.sender?.type === nextReply.sender?.type &&
      reply.author === nextReply.author &&
      reply.avatar === nextReply.avatar &&
      reply.summary === nextReply.summary &&
      reply.time === nextReply.time
    )
  })
}

function areMentionTargetsEqual(
  previous: ConversationPanelMessage["mentionTarget"],
  next: ConversationPanelMessage["mentionTarget"]
) {
  return (
    previous === next ||
    (previous !== null &&
      next !== null &&
      previous.id === next.id &&
      previous.label === next.label &&
      previous.targetType === next.targetType)
  )
}

function areReplyTargetsEqual(
  previous: ConversationPanelMessage["replyTo"],
  next: ConversationPanelMessage["replyTo"]
) {
  return (
    previous === next ||
    (previous !== undefined &&
      next !== undefined &&
      previous.id === next.id &&
      previous.author === next.author &&
      previous.summary === next.summary)
  )
}

function areAppProfilesEqual(
  previous: ConversationPanelMessage["senderAppProfile"],
  next: ConversationPanelMessage["senderAppProfile"]
) {
  return (
    previous === next ||
    (previous !== null &&
      next !== null &&
      previous.id === next.id &&
      previous.avatar === next.avatar &&
      previous.description === next.description &&
      previous.name === next.name &&
      previous.online === next.online)
  )
}

export function messageBodyUsesMentionLabels(
  body: ConversationPanelMessage["body"]
): boolean {
  if (
    body.type === "text" ||
    body.type === "markdown" ||
    body.type === "choice" ||
    body.type === "image" ||
    body.type === "video"
  ) {
    const content =
      body.type === "image" || body.type === "video"
        ? body.caption
        : body.content
    return Boolean(content?.includes("{(@"))
  }

  if (body.type === "forward_bundle") {
    return body.items.some((item) => messageBodyUsesMentionLabels(item.body))
  }

  return false
}
