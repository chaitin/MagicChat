import type { CloudFile, SDKSession } from "@/adapters/sdk/contracts"
import type { ClientMessage } from "@/core/models"
import { normalizeClientMessage } from "@/data/messages/message-normalizer"
import { displayMessage, isRevoked } from "../../../../../shared/sdk-display"

type Client = SDKSession["client"]
type Source = Pick<Client, "subscribe"> & {
  messages: Pick<Client["messages"], "listCloudAttachments" | "listAttachments" | "get">
}
export const mediaTypes = { file: "文件", image: "图片", video: "视频", voice: "语音" } as const
export type MediaKind = keyof typeof mediaTypes
type Entry = CloudFile & { message?: ClientMessage }
export type FileSnapshot = { items: Entry[]; loading: boolean; failed: boolean; more: boolean }

async function loadPage(
  api: Source["messages"],
  conversationId: string,
  type: MediaKind,
  cursor: string | null | undefined,
  signal: AbortSignal,
) {
  const query = { conversationId, limit: 20, cursor }
  if (type === "file") return api.listCloudAttachments(query, { signal })
  const page = await api.listAttachments({ ...query, type }, { signal })
  const items: Entry[] = []
  for (const raw of page.items) {
    if (
      raw.conversationId !== conversationId ||
      raw.conversation_id !== conversationId ||
      raw.sendStatus !== "sent" ||
      isRevoked(raw)
    )
      continue
    const message = normalizeClientMessage(displayMessage(raw), raw.parsedBody)
    const body = message.body
    if (body.type !== type || message.seq <= 0) continue
    items.push({
      message_id: message.id,
      file_id: body.fileId,
      seq: message.seq,
      created_at: message.createdAt,
      name:
        body.type === "video"
          ? body.name
          : body.type === "voice"
            ? body.transcript || "语音"
            : body.caption || "图片",
      size_bytes: body.type === "image" ? 0 : body.sizeBytes,
      message,
    })
  }
  return { items, nextCursor: page.nextCursor }
}

export function observeFiles(
  client: Source,
  conversationId: string,
  publish: (view: FileSnapshot) => void,
  kind: MediaKind = "file",
) {
  const cancel = new AbortController()
  const { signal } = cancel
  let cursor: string | null | undefined
  let loading = false
  let items: Entry[] = []
  const removed = new Set<number>()
  function emit(failed = false) {
    if (!signal.aborted) publish({ items, loading, failed, more: cursor !== null })
  }
  function remove(seq: number) {
    removed.add(seq)
    items = items.filter((row) => row.seq !== seq)
    emit()
  }
  const off = client.subscribe(({ name, data: event }) => {
    if (signal.aborted) return
    if (name !== "messages.changed" || event?.conversationId !== conversationId) return
    for (const seq of event.removedSeqs ?? []) remove(seq)
    for (const row of items) {
      if (!event.ids?.includes(row.message_id)) continue
      void client.messages.get(row.message_id).then(
        (m) => {
          if (signal.aborted) return
          if (
            !m ||
            m.sendStatus !== "sent" ||
            isRevoked(m) ||
            m.id !== row.message_id ||
            m.seq !== row.seq ||
            m.conversationId !== conversationId ||
            m.conversation_id !== conversationId
          )
            remove(row.seq)
        },
        () => remove(row.seq),
      )
    }
  })
  async function more() {
    if (loading || cursor === null || signal.aborted) return
    loading = true
    emit()
    try {
      const page = await loadPage(client.messages, conversationId, kind, cursor, signal)
      if (signal.aborted) return
      if (page.nextCursor != null && page.nextCursor === cursor) throw Error("cursor_stalled")
      const seen = new Set(items.map((row) => row.message_id))
      items = [...items, ...page.items.filter((row) => !seen.has(row.message_id) && !removed.has(row.seq))]
      cursor = page.nextCursor
      loading = false
      emit()
      return {
        messages: items.flatMap((item) => (item.message ? [item.message] : [])),
        more: cursor !== null,
        isError: false,
      }
    } catch {
      loading = false
      emit(true)
      return { messages: [], more: cursor !== null, isError: true }
    }
  }
  void more()
  return {
    more,
    close() {
      cancel.abort()
      off()
    },
  }
}
