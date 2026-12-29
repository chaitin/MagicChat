import type {
  DesktopConversation,
  DesktopMessage,
  DesktopMessageBody,
} from "../../../shared/account-data.ts"
import type { ForwardItem, ReadMessage, ReadRoom } from "../../../shared/sdk-chat.ts"
import type { MediaItem } from "../../../shared/sdk-media.ts"
import type { OutgoingRow } from "../../../shared/sdk-compose.ts"

const topicLifetime = 60 * 60 * 1000

// 仅筛选侧栏，完整会话列表仍供历史话题、搜索定位和转发使用。
export function sidebarConversations(
  conversations: DesktopConversation[],
  selected: string | undefined,
  now: number,
) {
  let nextExpiry = Infinity
  const visible = conversations.filter((item) => {
    if (item.type !== "topic" || item.unreadCount > 0 || item.id === selected) return true
    const activity = Date.parse(item.lastMessageAt ?? item.createdAt)
    if (!Number.isFinite(activity) || now - activity > topicLifetime) return false
    nextExpiry = Math.min(nextExpiry, activity + topicLifetime + 1)
    return true
  })
  return { visible, nextExpiry }
}

// 仅转换展示数据，不以消息 ID 代替文件标识，媒体仍由 Main 颁发的短期键渲染。
export function conversationRow(card: ReadRoom): DesktopConversation {
  return {
    id: card.id,
    name: card.title,
    type: card.kind,
    topic:
      card.kind === "topic" && card.parentId
        ? {
            parentConversationId: card.parentId,
            sourceMessageId: card.sourceMessageId,
            participating: card.canRead,
            archived: false,
          }
        : undefined,
    memberCount: card.memberCount ?? 0,
    avatarType:
      card.entity?.type ??
      (card.kind === "topic"
        ? "topic"
        : card.kind === "direct"
          ? "user"
          : card.kind === "app"
            ? "app"
            : "group"),
    avatarId: card.entity?.id ?? card.id,
    createdAt: card.time ? new Date(card.time).toISOString() : "",
    lastMessageAt: card.time ? new Date(card.time).toISOString() : null,
    lastMessageSummary: card.summary,
    pinned: card.pinned,
    notificationMuted: card.muted,
    isBuiltinAssistant: !!card.builtin,
    canSend: card.canSend,
    canModerateMessages: card.canModerate,
    unreadCount: card.unread,
    lastMessageSeq: card.lastSeq,
    lastReadSeq: card.lastRead,
    lastMentionedSeq: card.mentioned ? card.lastSeq : undefined,
  }
}
// 复用原组件的展示结构。fileId 槽位只放本页的随机授权键，不是服务端文件 ID。
export function mediaBody(item: MediaItem): Extract<DesktopMessageBody, { fileId: string }> {
  const fileId = item.key
  const { name, sizeBytes = 0, caption, captionType } = item
  switch (item.kind) {
    case "image":
      return { type: "image", fileId, width: item.width, height: item.height, caption, captionType }
    case "video":
      return { type: "video", fileId, name, sizeBytes, caption, captionType, contentType: "" }
    case "file":
      return { type: "file", fileId, name, sizeBytes }
    case "voice":
      return {
        type: "voice",
        fileId,
        sizeBytes,
        durationMS: item.durationMs ?? 0,
        transcript: item.transcript ?? "",
        contentType: "",
      }
  }
}

function displayBody(row: ReadMessage | ForwardItem): DesktopMessageBody {
  if (row.kind === "revoked") return { type: "revoked" }
  if (row.bundle?.length) {
    return {
      type: "forward_bundle",
      itemCount: row.bundle.length,
      items: row.bundle.map((item) => ({
        senderName: item.author,
        senderType: "",
        sentAt: item.time,
        summary: item.text,
        body: displayBody(item),
      })),
    }
  }
  if (row.media) return mediaBody(row.media)
  if (row.stickerId) return { type: "sticker", stickerId: row.stickerId }
  if ("chart" in row && row.chart) return row.chart
  return {
    type: row.kind === "markdown" ? "markdown" : "text",
    content: "content" in row ? (row.content ?? row.text) : row.text,
  }
}

export function displayReply(row: ReadMessage, quote?: ReadMessage): DesktopMessage["replyTo"] {
  if (!row.replyTo || row.kind === "revoked") return
  const source = quote?.id === row.replyTo ? quote : row.replyPreview
  return {
    id: row.replyTo,
    author: source?.author ?? "引用消息",
    summary: source?.text || "原消息暂不可用",
    ...(!source?.mine && source?.senderId && source.senderType && source.senderType !== "system"
      ? { senderId: source.senderId, senderType: source.senderType }
      : {}),
  }
}

export function displayMessage(
  row: ReadMessage,
  room: string,
  me: string,
  quote?: ReadMessage,
): DesktopMessage {
  const vote = row.details?.choice
  const body: DesktopMessageBody =
    row.kind === "revoked"
      ? { type: "revoked" }
      : row.senderType === "system"
        ? { type: "system_event", event: "system", summary: row.text }
        : vote
          ? {
              type: "choice",
              content: row.text.replace(/^\[投票\] /, ""),
              contentType: "text",
              selection: vote.selection,
              options: vote.options.map(({ id, label }) => ({ id, label })),
            }
          : (row.details?.chart ?? displayBody(row))
  return {
    id: row.id,
    conversationId: room,
    seq: row.seq,
    createdAt: row.time,
    senderId: row.mine ? me : (row.senderId ?? ""),
    senderType: row.senderType ?? "user",
    senderName: row.mine ? "" : row.author,
    isMine: row.mine,
    bodyType: body.type,
    topic: row.kind === "revoked" ? undefined : row.topic,
    content: row.text,
    clientMessageId: "",
    body,
    replyTo: displayReply(row, quote),
    reactions:
      row.details?.reactions.map((r) => ({
        text: r.text,
        count: r.count,
        reactedByMe: r.mine,
        users: r.first ? [r.first] : r.mine && r.count === 1 ? [{ id: me, name: "我" }] : [],
      })) ?? [],
    choice: vote
      ? {
          myOptionIds: vote.mine,
          responseCount: vote.total,
          options: vote.options.map(({ id, count }) => ({ id, responseCount: count })),
        }
      : undefined,
  }
}
// 只向按服务端 seq 排好的窗口插入本地行，绝不改变确认行顺序或让待发参与已读。
export function mergeOutgoing(confirmed: ReadMessage[], outbox: OutgoingRow[]) {
  const merged: (ReadMessage | OutgoingRow)[] = []
  const timeOf = (row: OutgoingRow) =>
    row.localId && Number.isFinite(row.time) ? row.time : Infinity
  const locals = [...outbox].sort(
    (a, b) => timeOf(a) - timeOf(b) || (a.localId || Infinity) - (b.localId || Infinity),
  )
  let index = 0
  for (const row of confirmed) {
    const time = Date.parse(row.time)
    while (index < locals.length) {
      const local = locals[index]
      if (
        timeOf(local) < time ||
        (local.time === time && local.localId && local.localId < (row.localId ?? 0))
      ) {
        merged.push(local)
        index++
      } else break
    }
    merged.push(row)
  }
  return merged.concat(locals.slice(index))
}

export function displayPending(row: OutgoingRow, room: string, me: string): DesktopMessage {
  const message = displayMessage(
    {
      id: "pending:" + row.clientMessageId,
      seq: 0,
      time: Number.isFinite(new Date(row.time).getTime()) ? new Date(row.time).toISOString() : "",
      mine: true,
      author: "我",
      kind: "text",
      text: row.text,
      media: row.media,
      stickerId: row.stickerId,
    },
    room,
    me,
  )
  return {
    ...message,
    clientMessageId: row.clientMessageId,
    deliveryStatus: row.status === "failed" ? "failed" : "sending",
  }
}
