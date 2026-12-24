import type { ConversationSnapshot, SDKClient } from "@/adapters/sdk/contracts"
import { conversationAccessLost } from "@/adapters/sdk/conversation-access"
import { sdkConversationCard } from "@/features/messages/sdk-conversation-model"
import { normalizePage } from "./history"

type Messages = SDKClient["messages"]
export type MessageHit = { id: string; conversationId: string; summary: string; seq: number }

export function validCloudKeyword(keyword: string) {
  const size = Array.from(keyword.trim()).length
  return size >= 2 && size <= 200
}

export async function findCloudMessages(
  api: Pick<Messages, "searchCloud">,
  keyword: string,
  signal: AbortSignal,
) {
  if (!validCloudKeyword(keyword)) throw Error("invalid_keyword")
  const page = await api.searchCloud({ keyword: keyword.trim() }, { signal })
  const hits: MessageHit[] = []
  for (const { conversation, message } of page.items) {
    if (message.conversation_id !== conversation.id || message.revoked_at || !message.id || message.seq <= 0)
      continue
    hits.push({ id: message.id, conversationId: conversation.id, seq: message.seq, summary: message.summary })
  }
  return { hits, next: null }
}

// 搜索页只保留定位信息和摘要，避免把完整正文、原生文件引用带入导航状态。
export async function findMessages(
  api: Pick<Messages, "search">,
  keyword: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const page = await api.search({ keyword: keyword.trim(), cursor, limit: 30 }, { signal })
  const hits: MessageHit[] = []
  for (const row of page.items) {
    const { conversationId, id, seq, summary } = row
    if (
      row.sendStatus !== "sent" ||
      row.revoked ||
      row.revoked_at ||
      typeof id !== "string" ||
      !id ||
      typeof conversationId !== "string" ||
      row.conversation_id !== conversationId ||
      typeof seq !== "number" ||
      seq <= 0
    )
      continue
    hits.push({ id, conversationId, seq, summary: typeof summary === "string" ? summary : "" })
  }
  return { hits, next: page.nextCursor }
}

export function messageResults(rows: ConversationSnapshot[], hits: MessageHit[]) {
  const cards = new Map(rows.filter((row) => !row.hidden).map((row) => [row.id, row]))
  const seen = new Set<string>()
  return hits.flatMap((hit) => {
    const row = cards.get(hit.conversationId)
    if (!row || hit.seq < (row.history_visible_from_seq ?? 1)) return []
    const parent = row.parentId ? cards.get(row.parentId) : undefined
    if (row.type === "topic" && (!parent || parent.type === "topic")) return []
    const key = hit.conversationId + ":" + hit.id
    if (seen.has(key)) return []
    seen.add(key)
    return [
      { type: "conversation" as const, key, conversation: sdkConversationCard(row, parent), message: hit },
    ]
  })
}

export async function locateMessage(
  api: Pick<Messages, "locate">,
  conversationId: string,
  messageId: string,
  signal: AbortSignal,
) {
  const page = await api.locate({ conversationId, messageId, before: 20, after: 20 }, { signal })
  const target = page.messages[page.targetIndex]
  if (target?.id !== messageId || target.sendStatus !== "sent" || target.revoked || target.revoked_at)
    throw Error("missing_target")
  const messages = normalizePage(page, conversationId)
  const row = messages.find((m) => m.id === messageId)
  if (!row || row.body.type === "revoked") throw Error("missing_target")
  return { messages, gap: page.gap, older: page.hasMoreBefore, newer: !!page.hasMoreAfter }
}

type Direction = "older" | "newer"
export type LocatedWindow = Awaited<ReturnType<typeof locateMessage>> & {
  loading?: Direction
  failed?: Direction
}
type ReaderSource = Pick<SDKClient, "subscribe"> & {
  messages: Pick<Messages, "locate" | "list">
}

// 定位区域独立于实时消息和发送队列；SDK 可以返回稀疏序号，不能用页长推测边界。
export function observeLocated(
  client: ReaderSource,
  conversationId: string,
  parentId: string | undefined,
  messageId: string,
  publish: (value: LocatedWindow | null | undefined) => void,
) {
  let controller = new AbortController(),
    closed = false
  let window: LocatedWindow | undefined
  function end() {
    if (closed) return
    closed = true
    controller.abort()
    window = undefined
    publish(null)
  }
  async function load() {
    controller.abort()
    controller = new AbortController()
    const { signal } = controller
    window = undefined
    publish(undefined)
    try {
      const result = await locateMessage(client.messages, conversationId, messageId, signal)
      if (!signal.aborted) {
        window = result
        publish(result)
      }
    } catch {
      if (!signal.aborted) end()
    }
  }
  async function more(direction: Direction) {
    if (closed || !window || window.loading || !window[direction]) return
    const before = direction === "older",
      previous = window
    const edge = (before ? previous.messages.at(-1) : previous.messages[0])?.seq
    if (!edge) return
    const { signal } = controller
    window = { ...previous, loading: direction, failed: undefined }
    publish(window)
    try {
      const page = await client.messages.list(
        { conversationId, limit: 40, ...(before ? { beforeSeq: edge } : { afterSeq: edge }) },
        { signal },
      )
      if (signal.aborted) return
      const ids = new Set(previous.messages.map((m) => m.id)),
        seqs = new Set(previous.messages.map((m) => m.seq))
      const rows = normalizePage(page, conversationId).filter((m) => {
        if ((before ? m.seq >= edge : m.seq <= edge) || ids.has(m.id) || seqs.has(m.seq)) return false
        ids.add(m.id)
        seqs.add(m.seq)
        return true
      })
      const hasMore = before ? page.hasMoreBefore : !!page.hasMoreAfter
      if (!rows.length && hasMore) throw Error("cursor_stalled")
      window = {
        ...previous,
        messages: before ? [...previous.messages, ...rows] : [...rows, ...previous.messages],
        gap: previous.gap || !!page.gap,
        [direction]: hasMore,
        loading: undefined,
        failed: undefined,
      }
    } catch (error) {
      if (signal.aborted) return
      if (
        ["conversation_unavailable", "unauthorized", "forbidden", "account_mismatch"].includes(
          (error as { code?: string })?.code ?? "",
        )
      ) {
        end()
        return
      }
      window = { ...previous, failed: direction }
    }
    publish(window)
    return window
  }
  const stop = client.subscribe((change) => {
    if (closed) return
    if (conversationAccessLost(change, conversationId, parentId)) {
      end()
      return
    }
    const { name, data: event } = change
    if (name !== "messages.changed" || event?.conversationId !== conversationId || !window) return
    const anchor = window.messages.find((row) => row.id === messageId)
    if (!anchor || event.removedSeqs?.includes(anchor.seq)) {
      end()
      return
    }
    if (
      !event.ids ||
      window.messages.some((m) => event.ids?.includes(m.id) || event.removedSeqs?.includes(m.seq))
    )
      void load()
  })
  void load()
  return {
    more,
    close() {
      closed = true
      controller.abort()
      stop()
    },
  }
}
