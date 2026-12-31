import type {
  ClientConversation,
  ClientMessage,
  ClientUser,
  ContactApp,
  ContactUser,
} from "@/lib/client-data-api"
import { getMessageSummary } from "@/lib/client-data-state"
import { conversationPreview } from "../../../../../shared/conversation-preview"
import {
  formatMentionTemplateText,
  type MentionLabelResolver,
} from "@/lib/message-mentions"

export function getConversationListPreview(
  conversation: ClientConversation,
  message: ClientMessage | undefined,
  mentionLabelResolver: MentionLabelResolver,
  currentUser: ClientUser,
  contactsById: ReadonlyMap<string, ContactUser>,
  appsById: ReadonlyMap<string, ContactApp>,
  options: { selected: boolean; draftText?: string }
) {
  // 正式入口直接消费 SDK 摘要。兼容已有的缓存调用方，不为预览加载历史。
  const revoked = message?.body.type === "revoked" || !!message?.revokedAt
  const sender =
    revoked || message?.body.type === "system_event"
      ? null
      : (message?.sender ?? conversation.lastMessageSender)
  const profile =
    sender?.type === "user"
      ? contactsById.get(sender.id)
      : sender?.type === "app"
        ? appsById.get(sender.id)
        : undefined
  const summary = revoked
    ? "该消息已被撤回"
    : message
      ? getMessageSummary(message)
      : conversation.lastMessageSummary
  return conversationPreview(
    {
      ...conversation,
      lastMessageSender: sender,
      lastMessageSummary: formatMentionTemplateText(
        summary,
        mentionLabelResolver
      ),
    },
    currentUser.id,
    { ...options, profile }
  )
}
