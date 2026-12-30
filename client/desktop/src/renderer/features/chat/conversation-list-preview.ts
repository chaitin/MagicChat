import type { DesktopConversation } from "../../../shared/account-data.ts"
import { conversationPreview } from "../../../../../shared/conversation-preview.ts"
import { formatMentionText, type MentionLabelResolver } from "../../lib/message-mentions.ts"

export function getConversationPreview(
  conversation: DesktopConversation,
  mentionLabelResolver: MentionLabelResolver,
  currentUserId: string,
  selected: boolean,
  draftText?: string,
) {
  const sender = conversation.lastMessageSender
  const name =
    sender?.id && (sender.type === "user" || sender.type === "app")
      ? mentionLabelResolver({ id: sender.id, type: sender.type })
      : undefined
  const lastMessageSummary = formatMentionText(
    conversation.lastMessageSummary,
    mentionLabelResolver,
  )
  return conversationPreview({ ...conversation, lastMessageSummary }, currentUserId, {
    selected,
    draftText,
    profile: { name },
  })
}
