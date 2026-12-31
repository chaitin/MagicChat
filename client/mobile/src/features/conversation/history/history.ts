import type { ClientMessage, ClientMessageBody } from "@/core/models"
import { normalizeClientMessage } from "@/data/messages/message-normalizer"
import { readConfirmedBody } from "@/adapters/sdk/message-body"
import type { OptimisticMessage } from "@/features/conversation/optimistic-message-model"
import type { SDKClient, SDKMessagePage } from "@/adapters/sdk/contracts"
import { displayMessage, displayTime, fromUser, isRevoked, messageReply } from "../../../../../shared/sdk-display"

export type HistorySource = {
  watch(...args: Required<Parameters<SDKClient["messages"]["watch"]>>): () => void
}

export const PAGE_SIZE = 40
export type PendingMessage = Pick<OptimisticMessage, "message" | "status"> & { localId: number }
type Page = {
  beforeSeq?: number
  sourceMessage?: SDKMessagePage["sourceMessage"]
  rows: ClientMessage[]
  outbox?: PendingMessage[]
  more: boolean
  stop?: () => void
  pending: boolean
  error?: Error
}
export type HistorySnapshot = {
  messages: ClientMessage[]
  sourceMessage?: SDKMessagePage["sourceMessage"]
  outbox: PendingMessage[]
  isLoading: boolean
  isFetchingOlder: boolean
  olderCursor?: number
  hasOlder: boolean
  error: Error | null
  olderError: Error | null
}

// 待发附件还没有远端 fileId。只投影展示字段，不把暂存键、选择器 URI 或上传请求交给气泡。
function pendingBody(value: unknown): ClientMessageBody | null {
  const body = value as Record<string, unknown> | undefined
  if (body?.type === "text" && typeof body.content === "string")
    return { type: "text", content: body.content }
  if (body?.type === "entity_card") return { type: "text", content: "[名片]" }
  if (body?.type === "sticker") return readConfirmedBody(body) ?? null
  if (!body) return null
  const sizeBytes =
    typeof body.size_bytes === "number" && Number.isSafeInteger(body.size_bytes) && body.size_bytes > 0
      ? body.size_bytes
      : 0
  const name = typeof body.name === "string" && !/[\\/\r\n]/.test(body.name) ? body.name.trim() : ""
  const caption = typeof body.caption === "string" ? body.caption.trim() : ""
  const description = caption
    ? { caption, captionType: body.caption_type === "markdown" ? ("markdown" as const) : ("text" as const) }
    : {}
  switch (body.type) {
    case "video":
      return {
        type: "video",
        fileId: "",
        name: name || "视频",
        sizeBytes,
        contentType: body.content_type === "video/webm" ? "video/webm" : "video/mp4",
        ...description,
      }
    case "image":
      return {
        type: "image",
        fileId: "",
        ...description,
        width: typeof body.width === "number" && body.width > 0 ? body.width : undefined,
        height: typeof body.height === "number" && body.height > 0 ? body.height : undefined,
      }
    case "file":
      return { type: "file", fileId: "", name: name || "文件", sizeBytes }
    case "voice": {
      // SDK 暂存使用表单字段，时长在服务端确认前是数字字符串。
      const duration = typeof body.duration_ms === "string" ? Number(body.duration_ms) : body.duration_ms
      return {
        type: "voice",
        fileId: "",
        sizeBytes,
        durationMS: typeof duration === "number" && duration > 0 && duration <= 60_000 ? duration : 0,
        contentType: body.content_type === "audio/webm" ? "audio/webm" : "audio/mp4",
        transcript: typeof body.transcript === "string" ? body.transcript.trim() : "",
      }
    }
    default:
      return null
  }
}

function pendingMessages(page: SDKMessagePage, conversationId: string, userId: string) {
  const result: PendingMessage[] = []
  for (const raw of page.messages) {
    const { sendStatus, localId, localCreatedAt, clientMessageId } = raw
    if (sendStatus !== "pending" && sendStatus !== "retrying" && sendStatus !== "failed") continue
    if (raw.conversationId !== conversationId || raw.conversation_id !== conversationId) continue
    if (!fromUser(raw, userId) || isRevoked(raw)) continue
    const createdAt = displayTime(localCreatedAt)
    const body = pendingBody(raw.body)
    if (!body) continue
    if (
      typeof localId !== "number" ||
      !Number.isSafeInteger(localId) ||
      localId <= 0 ||
      !createdAt ||
      typeof clientMessageId !== "string" ||
      !clientMessageId
    )
      continue
    const message: ClientMessage = {
      body,
      sender: { type: "user", id: userId },
      conversationId,
      id: "local:" + localId,
      seq: 0,
      clientMessageId,
      createdAt,
      reactionVersion: 0,
      reactions: [],
      replyToMessageId: messageReply(raw),
    }
    result.push({
      localId,
      message,
      status: sendStatus === "failed" ? "failed" : "sending",
    })
  }
  return result.sort((a, b) => b.localId - a.localId)
}

// 已读仍只关心最新确认消息。表情的可见范围还包括待发消息和话题来源，不参与附件预读。
export function visibleHistoryTargets(
  messages: ClientMessage[],
  displayed: readonly Pick<ClientMessage, "id" | "body">[] = messages,
) {
  const tracked = new Set<string>()
  if (messages.length) tracked.add(messages[0].id)
  for (const { id, body } of messages) if (body.type === "image" || body.type === "voice") tracked.add(id)
  for (const { id, body } of displayed) if (body.type === "sticker") tracked.add(id)
  return (previous: ReadonlySet<string>, visible: ReadonlySet<string>) => {
    const next = new Set<string>()
    for (const id of visible) if (tracked.has(id)) next.add(id)
    if (previous.size === next.size && [...next].every((id) => previous.has(id))) return previous
    return next
  }
}

export function visibleReadSeq(messages: ClientMessage[], visible: ReadonlySet<string>) {
  const latest = messages[0]
  return latest && visible.has(latest.id) ? latest.seq : 0
}

export function normalizePage(page: SDKMessagePage, conversationId: string, before?: number) {
  const rows: ClientMessage[] = []
  for (const raw of page.messages) {
    if (raw.sendStatus !== "sent") continue
    if (raw.conversation_id !== conversationId || raw.conversationId !== conversationId)
      throw Object.assign(Error("会话不匹配"), { code: "account_mismatch" })
    const row = normalizeClientMessage(displayMessage(raw), raw.parsedBody)
    if (row.seq > 0 && (before === undefined || row.seq < before)) rows.push(row)
  }
  return rows.sort((a, b) => b.seq - a.seq)
}

// SDK 的每一页是替换式快照。新消息挤出页尾时，下一页必须改用新游标，否则两页之间会少消息。
export function observeHistory(
  api: HistorySource,
  conversationId: string,
  userId: string,
  publish: (snapshot: HistorySnapshot) => void,
) {
  const pages: Page[] = []
  type Result = { isError: boolean; messages: ClientMessage[]; more: boolean }
  const waiters = new Set<(result: Result) => void>()
  function finishPage(isError: boolean, messages: ClientMessage[] = [], more = false) {
    for (const done of waiters) done({ isError, messages, more })
    waiters.clear()
  }
  let depth = 1
  let closed = false
  let pageRows: ClientMessage[][] = []
  let messages: ClientMessage[] = []
  let pending: PendingMessage[] | undefined
  let outbox: PendingMessage[] = []
  function trim(index: number) {
    for (const page of pages.splice(index)) page.stop?.()
  }
  function emit() {
    const first = pages[0],
      tail = pages[pages.length - 1]
    if (closed || !first) return
    // 加载中、重试和失败只更新页状态，避免给呈现层、附件层和 FlatList 发送同一批新数组。
    const parts = pages.filter((page) => page.rows.length).map((page) => page.rows)
    const changed = parts.length !== pageRows.length || parts.some((part, i) => pageRows[i] !== part)
    if (changed) {
      const unique = new Map<string, ClientMessage>()
      for (const rows of parts) for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row)
      messages = Array.from(unique.values())
      pageRows = parts
    }
    const cursor = tail.pending || tail.error ? tail.beforeSeq : tail.rows.at(-1)?.seq
    if (!tail.pending) finishPage(!!tail.error || !!first.error, messages, tail.more)
    if (pending !== first.outbox || (changed && pending?.length)) {
      pending = first.outbox
      if (pending?.length) {
        const confirmed = new Set(
          messages
            .filter((m) => m.sender.type === "user" && m.sender.id === userId)
            .map((m) => m.clientMessageId),
        )
        outbox = pending.filter((item) => !confirmed.has(item.message.clientMessageId))
      } else if (outbox.length) outbox = []
    }
    publish({
      messages,
      sourceMessage: tail.more || tail.pending || tail.error ? undefined : tail.sourceMessage,
      outbox,
      isLoading: first.pending,
      isFetchingOlder: tail !== first && tail.pending,
      olderCursor: cursor,
      hasOlder: !!cursor && (tail.more || !!tail.error || tail.pending),
      error: first.error ?? null,
      olderError: tail !== first ? (tail.error ?? null) : null,
    })
  }
  function load(index: number, beforeSeq?: number) {
    trim(index)
    const slot: Page = { beforeSeq, rows: [], more: false, pending: true }
    pages.push(slot)
    function fail(error: unknown) {
      if (closed || pages[index] !== slot) return
      const code = (error as { code?: string })?.code
      if (code === "conversation_unavailable" || code === "unauthorized" || code === "account_mismatch") {
        trim(0)
        pages.push({ rows: [], more: false, pending: false, error: Error("当前会话已不可用") })
      } else {
        trim(index + 1)
        slot.pending = false
        slot.error = Error("加载消息失败，请重试")
      }
      emit()
    }
    try {
      const stop = api.watch(
        { conversationId, limit: PAGE_SIZE, beforeSeq },
        (page) => {
          if (closed || pages[index] !== slot) return
          try {
            slot.rows = normalizePage(page, conversationId, beforeSeq)
            slot.sourceMessage = page.sourceMessage
            if (index === 0) slot.outbox = pendingMessages(page, conversationId, userId)
            const cursor = slot.rows.at(-1)?.seq
            slot.pending = false
            slot.error = undefined
            slot.more = page.hasMoreBefore && !!cursor && cursor > 1
            if (!slot.more) trim(index + 1)
            else if (index + 1 < depth && pages[index + 1]?.beforeSeq !== cursor) load(index + 1, cursor)
            emit()
          } catch (error) {
            fail(error)
          }
        },
        fail,
      )
      if (pages[index] === slot) slot.stop = stop
      else stop()
    } catch (error) {
      fail(error)
    }
  }
  load(0)
  function older() {
    const last = pages.at(-1)
    if (closed || !last || last.pending) return
    if (last.error && last.beforeSeq) load(pages.length - 1, last.beforeSeq)
    else if (last.more) {
      depth = pages.length + 1
      load(pages.length, last.rows.at(-1)?.seq)
    }
    emit()
  }
  return {
    older,
    fetchOlder(): Promise<Result> {
      if (closed || !pages.length) return Promise.resolve({ isError: true, messages: [], more: false })
      return new Promise<Result>((resolve) => {
        waiters.add(resolve)
        older()
      })
    },
    close() {
      closed = true
      finishPage(true)
      trim(0)
      pageRows = []
      messages = []
      pending = undefined
      outbox = []
    },
  }
}
