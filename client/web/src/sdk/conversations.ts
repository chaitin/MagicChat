import type { Conversation } from "@sdk"
import type { ClientConversation } from "@/lib/client-api/types"
export function cards(rows: Conversation[]): ClientConversation[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return rows.map((row): ClientConversation => {
    const peer = row.entityProfile,
      last = row.lastMessage,
      sender = last?.senderProfile
    const parent = row.parentId ? byId.get(row.parentId) : undefined
    return {
      id: row.id,
      type: row.type,
      name:
        row.type === "topic"
          ? String(row.topic_name || row.name)
          : peer?.nickname || peer?.name || row.name,
      avatar: peer?.avatar || row.avatar || "",
      createdAt: new Date(row.createdAt ?? 0).toISOString(),
      lastMessageAt: row.last_message_at ?? null,
      lastMessageId: last?.id ?? null,
      lastMessageSeq: row.lastMessageSeq,
      lastMessageSummary: last?.summary ?? "",
      lastMessageSender:
        last?.senderId && last.type !== "system_event"
          ? {
              id: last.senderId,
              name: sender?.name || last.senderName || "",
              nickname: sender?.nickname || "",
              type: sender?.type === "app" ? "app" : "user",
            }
          : null,
      lastChoiceSeq: Number(row.last_choice_seq ?? 0),
      lastMentionedSeq: Number(row.last_mentioned_seq ?? 0),
      lastReadSeq: row.lastReadSeq,
      memberCount: row.memberCount ?? 0,
      notificationMuted: row.muted,
      pinned: row.pinned,
      canSend: row.canSend ?? undefined,
      unreadCount: row.unreadCount,
      visibility: row.visibility === "public" ? "public" : "private",
      members:
        peer && peer.type !== "group"
          ? [
              {
                id: peer.id,
                type: peer.type,
                name: peer.name,
                nickname: peer.nickname ?? "",
                avatar: peer.avatar ?? "",
                email: "",
                phone: "",
                role: "member",
              },
            ]
          : undefined,
      topic:
        row.type === "topic" && row.parentId
          ? {
              parentConversationId: row.parentId,
              parentConversationName: parent?.name ?? "",
              parentConversationType:
                parent?.type === "app" || parent?.type === "direct"
                  ? parent.type
                  : "group",
              archived: !!row.archived,
              participating: !!row.participating,
              sourceMessageId: String(row.source_message_id ?? ""),
              sourceMessageSeq: Number(row.source_message_seq ?? 0),
              sourceSender: { id: "", type: "user", name: "", avatar: "" },
            }
          : undefined,
    }
  })
}
