import type {
  ClientConversation,
  ClientMessage,
  ClientUser,
  ContactApp,
  ContactUser,
} from "@/lib/client-data-api"
import { getMessageSummary } from "@/lib/client-data-state"
import {
  formatMentionTemplateText,
  type MentionLabelResolver,
} from "@/lib/message-mentions"

export function getConversationListDescription(
  conversation: ClientConversation,
  message: ClientMessage | undefined,
  mentionLabelResolver: MentionLabelResolver,
  currentUser: ClientUser,
  contactsById: ReadonlyMap<string, ContactUser>,
  appsById: ReadonlyMap<string, ContactApp>
) {
  if (!message) {
    if (!conversation.lastMessageSummary) return "暂无消息"
    const summary = formatMentionTemplateText(
      conversation.lastMessageSummary,
      mentionLabelResolver
    )
    const showsSender =
      conversation.type === "group" ||
      (conversation.type === "topic" &&
        conversation.topic?.parentConversationType === "group")
    if (!showsSender || !conversation.lastMessageSender) return summary
    const sender = conversation.lastMessageSender
    if (sender.type === "system") return summary
    const senderName =
      sender.type === "user" && sender.id === currentUser.id
        ? "我"
        : sender.type === "user"
          ? contactsById.get(sender.id)?.nickname ||
            contactsById.get(sender.id)?.name ||
            sender.nickname ||
            sender.name
          : appsById.get(sender.id)?.name || sender.name
    return senderName ? `${senderName}：${summary}` : summary
  }

  const description = formatMentionTemplateText(
    getMessageSummary(message),
    mentionLabelResolver
  )
  const showsSender =
    conversation.type === "group" ||
    (conversation.type === "topic" &&
      conversation.topic?.parentConversationType === "group")
  if (!showsSender) {
    return description
  }
  const senderName = getCachedMessageSenderName(
    message,
    currentUser,
    contactsById,
    appsById
  )
  return senderName ? `${senderName}：${description}` : description
}

function getCachedMessageSenderName(
  message: ClientMessage,
  currentUser: ClientUser,
  contactsById: ReadonlyMap<string, ContactUser>,
  appsById: ReadonlyMap<string, ContactApp>
) {
  const sender = message.sender
  if (sender.type === "system" || message.body.type === "system_event")
    return ""
  if (sender.type === "user" && sender.id === currentUser.id) return "我"
  if (sender.type === "user") {
    const user = contactsById.get(sender.id)
    return user?.nickname.trim() || user?.name.trim() || ""
  }
  return appsById.get(sender.id)?.name.trim() || ""
}

export function getConversationListPreview({
  draftText,
  hasUnreadMention,
  hasUnreadChoice,
  lastChoiceSeq,
  lastMentionedSeq,
  messageDescription,
  selected,
}: {
  draftText: string | undefined
  hasUnreadMention: boolean
  hasUnreadChoice: boolean
  lastChoiceSeq: number
  lastMentionedSeq: number
  messageDescription: string
  selected: boolean
}) {
  if (selected) {
    return {
      alertLabel: null,
      description: messageDescription,
    }
  }

  if (hasUnreadChoice && lastChoiceSeq >= lastMentionedSeq) {
    return {
      alertLabel: "[选择]",
      description: messageDescription.replace(/(^|：)\[选择\]\s*/, "$1"),
    }
  }

  if (hasUnreadMention) {
    return {
      alertLabel: "[有人 @ 我]",
      description: messageDescription,
    }
  }

  if (draftText !== undefined) {
    return {
      alertLabel: "[草稿]",
      description: draftText,
    }
  }

  return {
    alertLabel: null,
    description: messageDescription,
  }
}
