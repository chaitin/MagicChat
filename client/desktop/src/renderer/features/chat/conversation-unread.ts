import type { DesktopConversation } from "../../../shared/account-data"

export function conversationUnreadIndicator(
  conversation: Pick<DesktopConversation, "unreadCount" | "notificationMuted">,
  selected = false,
): { label: string; text: string | null } | null {
  if (selected || conversation.unreadCount <= 0 || !Number.isFinite(conversation.unreadCount)) return null
  if (conversation.notificationMuted) return { label: "有未读消息", text: null }
  return {
    label: `${conversation.unreadCount} 条未读消息`,
    text: conversation.unreadCount > 99 ? "99+" : String(conversation.unreadCount),
  }
}

export function hasUnreadMention(
  conversation: Pick<DesktopConversation, "unreadCount" | "lastReadSeq" | "lastMentionedSeq">,
): boolean {
  return (
    conversation.unreadCount > 0 &&
    Number.isSafeInteger(conversation.lastMentionedSeq) &&
    (conversation.lastMentionedSeq ?? 0) > (conversation.lastReadSeq ?? 0)
  )
}

// 当前会话收信后，自动已读的回写可能晚于未读快照。仅在导航红点中排除它。
export function hasUnmutedUnreadConversations(
  conversations: ReadonlyArray<
    Pick<DesktopConversation, "unreadCount" | "notificationMuted"> & { id?: string }
  >,
  selectedId: string | null = null,
): boolean {
  return conversations.some(
    (conversation) =>
      conversation.id !== selectedId &&
      !conversation.notificationMuted &&
      Number.isFinite(conversation.unreadCount) &&
      conversation.unreadCount > 0,
  )
}

export function unmutedUnreadCount(
  conversations: ReadonlyArray<Pick<DesktopConversation, "unreadCount" | "notificationMuted">>,
): number {
  let count = 0
  for (const conversation of conversations) {
    if (
      !conversation.notificationMuted &&
      Number.isFinite(conversation.unreadCount) &&
      conversation.unreadCount > 0
    ) {
      count = Math.min(100, count + conversation.unreadCount)
    }
  }
  return Math.ceil(count)
}
