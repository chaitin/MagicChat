import type { ClientConversation } from "@/core/models"
import { createActivityTimeFormatter } from "@/domain/time/activity-time"
import {
  formatConversationUnreadDescription,
  getConversationListRows,
  getConversationUnreadAlertLabel,
  type ConversationListItemModel,
} from "@/features/messages/conversation-list-model"
import type { ConversationSnapshot, SDKSession } from "@/adapters/sdk/contracts"
import { conversationAccessLost } from "@/adapters/sdk/conversation-access"

function cardTitle(row: ConversationSnapshot) {
  const peer = row.entityProfile
  if (row.type === "topic") return row.name || "话题"
  return (
    peer?.nickname?.trim() ||
    peer?.name ||
    row.name ||
    (row.type === "group" ? "群聊" : row.type === "app" ? "应用" : "联系人")
  )
}

function asTime(ms: number | null | undefined) {
  if (ms == null) return null
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export function sdkConversationCard(
  row: ConversationSnapshot,
  parent?: ConversationSnapshot,
): ClientConversation {
  const last = row.lastMessage
  const sender = last?.senderProfile
  const peer = row.entityProfile ?? parent?.entityProfile
  return {
    id: row.id,
    type: row.type,
    name: cardTitle(row),
    avatar: peer?.avatar || row.avatar || parent?.avatar || "",
    createdAt: asTime(row.createdAt) ?? "",
    lastMessageAt: row.last_message_at ?? asTime(last?.createdAt),
    lastMessageSeq: row.lastMessageSeq,
    lastMessageId: last?.id ?? null,
    lastMessageSummary: last?.revoked ? "该消息已被撤回" : (last?.summary ?? ""),
    lastMessageSender:
      last?.type === "system_event"
        ? { id: "", type: "system", name: "系统", nickname: "" }
        : last?.senderId
          ? {
              id: last.senderId,
              type: sender?.type === "app" ? "app" : "user",
              name: sender?.name || last.senderName || "",
              nickname: sender?.nickname ?? "",
            }
          : null,
    lastReadSeq: row.lastReadSeq,
    lastChoiceSeq: typeof row.last_choice_seq === "number" ? row.last_choice_seq : 0,
    lastMentionedSeq: typeof row.last_mentioned_seq === "number" ? row.last_mentioned_seq : 0,
    isBuiltinAssistant: row.isBuiltinAssistant,
    pinned: row.pinned,
    notificationMuted: row.muted,
    unreadCount: row.unreadCount,
    memberCount: row.memberCount ?? 0,
    members:
      peer &&
      (((row.type === "topic" ? parent?.type : row.type) === "direct" && peer.type === "user") ||
        ((row.type === "topic" ? parent?.type : row.type) === "app" && peer.type === "app"))
        ? [
            {
              type: peer.type,
              id: peer.id,
              name: peer.name,
              nickname: peer.nickname ?? "",
              avatar: peer.avatar ?? "",
              email: "",
              phone: "",
              role: "member",
            },
          ]
        : undefined,
    canSend: row.canSend === true && !row.archived,
    canModerateMessages: row.canModerateMessages === true,
    visibility: "private",
    topic:
      row.type === "topic" && parent && parent.type !== "topic"
        ? {
            parentConversationId: parent.id,
            parentConversationType: parent.type,
            parentConversationName: cardTitle(parent),
            archived: !!row.archived,
            participating: !!row.participating,
            sourceMessageId: typeof row.source_message_id === "string" ? row.source_message_id : "",
            sourceMessageSeq: typeof row.source_message_seq === "number" ? row.source_message_seq : 0,
            sourceSender: { id: "", type: "user", avatar: "", name: "" },
          }
        : undefined,
  }
}

// 详情页不能从当前列表窗口推断权限：未参与和归档的话题都会被列表过滤掉。
export function observeActiveCard(
  client: Pick<SDKSession["client"], "subscribe"> & {
    conversations: Pick<SDKSession["client"]["conversations"], "get">
  },
  id: string,
  parentId: string | undefined,
  publish: (card: ClientConversation | null, failure?: "network" | "read") => void,
) {
  let generation = 0,
    live = true
  function close() {
    live = false
    publish(null)
  }
  async function reload() {
    const current = ++generation
    try {
      const [row, parent] = await Promise.all([
        client.conversations.get(id),
        parentId ? client.conversations.get(parentId) : undefined,
      ])
      if (!live || generation !== current) return
      if (
        !row ||
        row.id !== id ||
        row.hidden ||
        (row.type === "topic" &&
          (!parent ||
            parent.hidden ||
            parent.id !== parentId ||
            row.parentId !== parent.id ||
            parent.type === "topic"))
      ) {
        close()
        return
      }
      const card = sdkConversationCard(row, parent ?? undefined)
      if (parent?.canSend === false) card.canSend = false
      publish(card)
    } catch (error) {
      if (!live || generation !== current) return
      const code = (error as { code?: string })?.code ?? ""
      if (
        [
          "unauthorized",
          "forbidden",
          "conversation_unavailable",
          "account_mismatch",
          "auth_expired",
          "not_joined",
          "group_unavailable",
        ].includes(code)
      ) {
        close()
        return
      }
      // 未核实权限时不再展示旧内容，但读取失败不是撤权，仍要接收重连、重试和撤权通知。
      publish(null, ["network", "offline", "timeout"].includes(code) ? "network" : "read")
    }
  }
  const stop = client.subscribe((change) => {
    if (!live) return
    if (conversationAccessLost(change, id, parentId)) return close()
    const { name, data } = change
    if (name === "profiles.changed" || (name === "connection.changed" && data === "ready")) {
      void reload()
      return
    }
    if (name !== "conversations.changed") return
    const related = (key: string) => key === id || key === parentId
    if (!data?.ids || data.ids.some(related)) void reload()
  })
  void reload()
  return () => {
    live = false
    stop()
  }
}

export function sdkConversationItems(
  rows: ConversationSnapshot[],
  userId: string,
  now = new Date(),
): ConversationListItemModel[] {
  const visible = rows.filter((row) => !row.hidden)
  const byId = new Map(visible.map((row) => [row.id, row]))
  const conversations = visible.map((row) =>
    sdkConversationCard(row, row.parentId ? byId.get(row.parentId) : undefined),
  )
  const formatTime = createActivityTimeFormatter(now)
  return getConversationListRows({ conversations, now: now.getTime() }).map((item) => {
    const c = item.conversation
    const sender = c.lastMessageSender
    const group = c.type === "group" || c.topic?.parentConversationType === "group"
    const name = group && sender ? (sender.id === userId ? "我" : sender.nickname.trim() || sender.name) : ""
    const alert = getConversationUnreadAlertLabel(c) ?? (byId.get(c.id)?.mentioned ? "[有人 @ 我]" : null)
    const summary = c.lastMessageSummary || "暂无消息"
    return {
      ...item,
      description: formatConversationUnreadDescription(name ? name + "：" + summary : summary, alert),
      lastMessageTime: formatTime(c.lastMessageAt ?? c.createdAt),
      unreadAlertLabel: alert,
    }
  })
}
