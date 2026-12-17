import type { Client, Conversation, Message, Page } from "@sdk"
import { toast } from "sonner"
import { normalizeMessage } from "@/lib/client-api/message-normalizers"
import type {
  ClientConversation,
  ClientMessage,
  ClientMessageList,
  MessageResponse,
} from "@/lib/client-api/types"
import { messagePageLimit } from "@/lib/client-data-state"
import { sdkError } from "./runtime"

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
      lastMessageSender: last?.senderId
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

export function toMessage(client: Client, row: Message): ClientMessage {
  const pending = row.sendStatus !== "sent"
  const raw: MessageResponse = {
    ...(row as MessageResponse),
    revoked_at: typeof row.revoked_at === "string" ? row.revoked_at : undefined,
  }
  if (pending) {
    raw.id = "local:" + row.localId
    raw.created_at = new Date(Number(row.localCreatedAt)).toISOString()
    raw.seq = 0 // 待发消息没有服务端序号，不参与已读和翻页。
    // 暂存件尚无服务端文件 ID，不让预览组件提前取址。
    const labels: Record<string, string> = {
      file: "文件",
      image: "图片",
      video: "视频",
      voice: "语音",
      entity_card: "名片",
    }
    const kind = row.body?.type
    if (typeof kind === "string" && Object.hasOwn(labels, kind)) {
      raw.body = {
        type: "text",
        content:
          "[" +
          labels[kind] +
          "] " +
          (kind === "voice"
            ? (row.body?.transcript ?? "")
            : (row.body?.name ?? "")),
      }
    }
  }
  const message = normalizeMessage(raw)
  if (pending) {
    message.deliveryStatus = row.sendStatus === "failed" ? "failed" : "sending"
    if (message.deliveryStatus === "failed")
      message.retry = () => {
        void client.messages
          .retry(row.localId)
          .catch((e) => toast.error(sdkError(e)))
      }
  }
  return message
}

export function windowPage(client: Client, page: Page): ClientMessageList {
  const messages = page.messages.map((m) => toMessage(client, m))
  const confirmed = messages.filter((m) => !m.deliveryStatus)
  return {
    messages,
    page: {
      limit: messagePageLimit,
      oldestSeq: confirmed[0]?.seq ?? 0,
      newestSeq: confirmed.at(-1)?.seq ?? 0,
      hasMoreBefore: page.hasMoreBefore,
      hasMoreAfter: page.hasMoreAfter,
    },
  }
}
