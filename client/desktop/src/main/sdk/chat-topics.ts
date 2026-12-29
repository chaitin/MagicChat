import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import {
  displayTime,
  historyFloor,
  isRevoked,
  messageSender,
} from "../../../../shared/sdk-display.ts"
import { isRecord } from "../../shared/auth.ts"
import type { DesktopMessageTopicReply as Reply } from "../../shared/account-data.ts"
import type { ReadMessage, ReadRoom } from "../../shared/sdk-chat.ts"

type Room = Awaited<ReturnType<ActiveAccount["client"]["conversations"]["list"]>>[number]
export type TopicLink = {
  id: string
  parentId: string
  sourceId: string
  seq: number
  archived: boolean
}
export type TopicChange = (link: TopicLink, row?: Room) => boolean
const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(v)

function reply(value: unknown): Reply | undefined {
  if (!isRecord(value) || !validId(value.id) || isRevoked(value)) return
  const sender = messageSender(value)
  const createdAt = displayTime(value.createdAt, value.created_at)
  if (
    !sender ||
    sender.type === "system" ||
    !validId(sender.id) ||
    !createdAt ||
    !Number.isFinite(Date.parse(createdAt)) ||
    typeof value.summary !== "string"
  )
    return
  return {
    id: value.id,
    createdAt,
    senderId: sender.id,
    senderType: sender.type,
    summary: value.summary,
  }
}

export function messageTopic(raw: unknown): ReadMessage["topic"] {
  if (!isRecord(raw) || !validId(raw.conversation_id) || typeof raw.archived !== "boolean") return
  const recentReplies: Reply[] = []
  if (!raw.archived && Array.isArray(raw.recent_replies)) {
    for (const item of raw.recent_replies) {
      const safe = reply(item)
      if (safe) recentReplies.push(safe)
    }
  }
  return {
    conversationId: raw.conversation_id,
    archived: raw.archived,
    recentReplies: recentReplies.slice(-3),
  }
}

export function topicLink(row: Room, parent: ReadRoom | undefined): TopicLink | undefined {
  const sourceId = row.source_message_id,
    seq = row.source_message_seq
  if (
    row.type !== "topic" ||
    !parent ||
    parent.kind === "topic" ||
    row.parentId !== parent.id ||
    row.id === parent.id ||
    !validId(sourceId) ||
    typeof seq !== "number" ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    seq < parent.floor
  )
    return
  return { id: row.id, parentId: parent.id, sourceId, seq, archived: row.archived === true }
}

// 只在当前窗口关联来源和最近摘要，权限始终取自 SDK 会话，不从消息或创建回执推断。
export function topicLinks() {
  const sources = new Map<string, TopicLink & { recent: Reply[]; floor?: number }>()
  const revoked = new Set<string>()
  const unavailable = new Set<string>()
  function record(link: TopicLink, row?: Room) {
    const old = sources.get(link.sourceId)
    if (old && (old.id !== link.id || old.parentId !== link.parentId || old.seq !== link.seq))
      return false
    const archived = link.archived || !!old?.archived
    if (!row && old && !archived) return !unavailable.has(link.id)
    const floor = row ? historyFloor(row, Infinity) : undefined
    let recent = old?.recent ?? []
    const last = row?.lastMessage
    if (archived || row?.hidden || (floor && floor > (old?.floor ?? 1))) recent = []
    if (
      !archived &&
      row &&
      !row.hidden &&
      last &&
      last.seq >= (floor ?? Infinity) &&
      last.seq === row.lastMessageSeq
    ) {
      if (last.revoked) {
        revoked.add(last.id)
        recent = recent.filter((r) => r.id !== last.id)
      } else {
        const latest = reply(last)
        if (latest && !revoked.has(latest.id))
          recent = [...recent.filter((r) => r.id !== latest.id), latest].slice(-3)
      }
    }
    sources.set(link.sourceId, { ...link, archived, recent, floor })
    if (row && (row.hidden || !Number.isFinite(floor))) unavailable.add(link.id)
    else if (row) unavailable.delete(link.id)
    return !archived && !unavailable.has(link.id)
  }
  function project(
    parentId: string,
    m: ReadMessage,
    rooms: ReadonlyMap<string, ReadRoom>,
  ): ReadMessage {
    if (m.kind === "revoked" || !m.senderType || m.senderType === "system") return m
    const link = sources.get(m.id)
    const topic = m.topic
    if (!link && !topic) return m
    const id = link?.id ?? topic!.conversationId
    const mismatch =
      link &&
      (link.parentId !== parentId || link.seq !== m.seq || (topic && topic.conversationId !== id))
    const details = m.details ? { ...m.details, canStartTopic: false } : undefined
    const room = rooms.get(id)
    if (
      mismatch ||
      unavailable.has(id) ||
      id === parentId ||
      (room &&
        (room.kind !== "topic" || room.parentId !== parentId || room.sourceMessageId !== m.id))
    )
      return { ...m, details, topic: undefined }
    const archived = !!(link?.archived || topic?.archived)
    // 来源快照的回复没有序号，历史起点提高后只使用能核对序号的会话摘要。
    const replies = new Map<string, Reply>()
    if (!archived) {
      if ((link?.floor ?? 1) <= 1)
        for (const r of topic?.recentReplies ?? []) if (!revoked.has(r.id)) replies.set(r.id, r)
      for (const r of link?.recent ?? []) if (!revoked.has(r.id)) replies.set(r.id, r)
    }
    const recentReplies = [...replies.values()]
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(-3)
    return { ...m, details, topic: { conversationId: id, archived, recentReplies } }
  }
  return {
    record,
    project,
    source(card: ReadRoom, raw: unknown, rooms: ReadonlyMap<string, ReadRoom>) {
      if (card.kind !== "topic" || !card.sourceMessageId || !isRecord(raw) || isRevoked(raw)) return
      const link = sources.get(card.sourceMessageId)
      const parent = card.parentId && rooms.get(card.parentId)
      if (
        !parent ||
        !link ||
        link.archived ||
        unavailable.has(card.id) ||
        link.id !== card.id ||
        link.parentId !== parent.id ||
        link.seq < parent.floor ||
        raw.conversation_id !== parent.id ||
        (raw.conversationId != null && raw.conversationId !== parent.id) ||
        raw.id !== link.sourceId ||
        raw.seq !== link.seq
      )
        return
      return link
    },
    revokeReply(id: string) {
      revoked.add(id)
    },
    blocked: (id: string) => unavailable.has(id),
    remove(id: string) {
      unavailable.add(id)
    },
    prune(rooms: ReadonlyMap<string, ReadRoom>) {
      for (const [source, link] of sources) {
        const parent = rooms.get(link.parentId)
        if (!parent || link.seq < parent.floor) sources.delete(source)
      }
    },
  }
}
