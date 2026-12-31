import type { SDKClient, SDKEvent, SDKMessagePage } from "@/adapters/sdk/contracts"
import { conversationAccessLost } from "@/adapters/sdk/conversation-access"
import type { HistorySource } from "./history"
import { trackResource } from "@/diagnostics/mobile-memory"

type Reader = Pick<SDKClient, "subscribe"> & { messages: Pick<SDKClient["messages"], "list"> }
type Slot = {
  apply: (page: SDKMessagePage) => void
  ids: Set<string>
  seqs: Set<number>
  incomplete: boolean
  refresh: () => void
  fail: (error: unknown) => void
}

// 整个历史窗口只订阅一次。SDK 的通用 watch 按会话失效，直接每页 watch 会重读所有旧页。
export function historyPageSource(client: Reader, conversationId: string, parentId?: string): HistorySource & {
  refresh(): void
  applyLatest: (page: SDKMessagePage) => void
} {
  const pages = new Set<Slot>()
  let stop: (() => void) | undefined
  function changed(change: SDKEvent) {
    const head = pages.values().next().value
    if (!head) return
    if (conversationAccessLost(change, conversationId, parentId)) {
      head.fail({ code: "conversation_unavailable" })
      return
    }
    const { name, data: event } = change
    if (name !== "message.send_status_changed" && name !== "messages.changed") return
    if (event?.conversationId !== conversationId) return
    if (name === "message.send_status_changed") return head.refresh()
    const ids = new Set(event.ids)
    const removed = event.removedSeqs ?? []
    const unknown = !ids.size && !removed.length
    for (const page of pages) {
      let hit = false
      for (const id of ids)
        if (page.ids.has(id)) {
          hit = true
          ids.delete(id)
        }
      // 尚未返回或有断档的页也可能包含新补齐的旧记录。
      if (unknown || hit || page.incomplete || removed.some((seq) => page.seqs.has(seq))) page.refresh()
    }
    if (ids.size) head.refresh()
  }
  return {
    refresh() {
      for (const page of pages) page.refresh()
    },
    applyLatest(page) {
      pages.values().next().value?.apply(page)
    },
    watch(query, receive, fail) {
      const controller = new AbortController()
      const { signal } = controller
      let initial = true,
        running = false,
        dirty = false
      const slot: Slot = {
        ids: new Set(), seqs: new Set(), incomplete: true, refresh, fail,
        apply(page) {
          // 订阅读取和摘要兜底可能同时完成；合并到已有读取，不能覆盖更新的消息事件。
          if (running || dirty) refresh()
          else apply(page)
        },
      }
      function apply(page: SDKMessagePage) {
        if (signal.aborted) return
        initial = false
        slot.incomplete = !!page.gap
        slot.ids.clear()
        slot.seqs.clear()
        for (const row of page.messages) {
          if (typeof row.id === "string") slot.ids.add(row.id)
          if (typeof row.seq === "number") slot.seqs.add(row.seq)
        }
        if (typeof page.sourceMessage?.id === "string") slot.ids.add(page.sourceMessage.id)
        receive(page)
      }
      function refresh() {
        if (signal.aborted || dirty) return
        dirty = true
        if (!running) void Promise.resolve().then(read)
      }
      async function read() {
        if (signal.aborted || running) return
        running = true
        do {
          dirty = false
          try {
            const page = await client.messages.list({ ...query, localOnly: !initial }, { signal })
            apply(page)
          } catch (error) {
            if (!signal.aborted) fail(error)
          }
        } while (dirty && !signal.aborted)
        running = false
      }
      stop ??= client.subscribe(changed)
      pages.add(slot)
      const releasePage = trackResource("historyPages")
      void read()
      return () => {
        releasePage?.()
        pages.delete(slot)
        controller.abort()
        if (!pages.size) {
          stop?.()
          stop = undefined
        }
      }
    },
  }
}
