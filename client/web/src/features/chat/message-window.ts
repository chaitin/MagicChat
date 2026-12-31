import type { Page } from "@sdk"
import type { ClientConversationMessageState as State } from "@/lib/client-data-context"
import {
  createConversationMessageState,
  mergeConversationMessages,
} from "@/lib/client-data-state"
import { windowPage, type RetryMessage } from "@/sdk/messages"
// React 只持有已打开窗口的展示快照，序号、已读和发送任务均由 SDK 决定。
export function mergeWindow(
  retry: RetryMessage,
  state: State,
  page: Page,
  direction: "before" | "after" | "latest"
): State {
  const next = windowPage(retry, page)
  // 首次离线打开时缓存可能不完整，后续完整快照必须替换而不是拼接。
  if (
    direction === "latest" &&
    state.viewMode === "latest" &&
    state.page?.hasMoreAfter
  ) {
    state = createConversationMessageState()
  }
  const head = Math.max(state.latestKnownSeq, next.page.newestSeq)
  const end = state.page?.newestSeq ?? 0
  // 实时订阅只返回尾页。两页不相接时保留当前位置，向后翻页由 SDK 校验区间。
  const detached = end > 0 && next.page.oldestSeq > end + 1
  if (direction === "latest" && (state.viewMode === "history" || detached)) {
    const updates = new Map(next.messages.map((m) => [m.id, m]))
    return {
      ...state,
      viewMode: "history",
      page: state.page && { ...state.page, hasMoreAfter: true },
      messages: state.messages.map((m) => updates.get(m.id) ?? m),
      latestKnownSeq: head,
      pendingLatestMessageCount:
        state.viewMode === "history"
          ? state.pendingLatestMessageCount + head - state.latestKnownSeq
          : head - end,
    }
  }
  if (page.gap && direction !== "latest") return state
  const previous = state.messages.filter((m) => !m.deliveryStatus)
  // WS 可能先交付 [1,2,3,35]。区间未确认时只追加相邻行，不能把补页起点从 3 推到 35。
  // 完整页由 SDK 校验，允许合法的稀疏序号。
  let through = end
  const incoming = next.messages.filter((m) => {
    if (m.deliveryStatus) return false
    if (!page.gap || !end || m.seq <= through) return true
    if (m.seq !== through + 1) return false
    through = m.seq
    return true
  })
  const pending = (
    direction === "latest" ? next.messages : state.messages
  ).filter((m) => m.deliveryStatus)
  const merged = mergeConversationMessages(previous, incoming)
  const keys = new Set(merged.map((m) => m.clientMessageId))
  const pageInfo = {
    ...next.page,
    oldestSeq: merged[0]?.seq ?? 0,
    newestSeq: merged.at(-1)?.seq ?? 0,
  }
  if (direction === "latest" && page.gap && !end) pageInfo.hasMoreAfter = true
  if (direction === "before")
    pageInfo.hasMoreAfter = state.page?.hasMoreAfter ?? false
  if (direction === "after" && pageInfo.newestSeq < head)
    pageInfo.hasMoreAfter = true
  if (
    direction === "after" ||
    (direction === "latest" &&
      state.page &&
      state.page.oldestSeq > 0 &&
      state.page.oldestSeq < next.page.oldestSeq)
  )
    pageInfo.hasMoreBefore = state.page?.hasMoreBefore ?? false
  const history =
    direction === "before"
      ? state.viewMode === "history"
      : direction === "after" && pageInfo.hasMoreAfter
  return {
    ...state,
    loaded: true,
    loading: false,
    error: null,
    page: pageInfo,
    messages: [
      ...merged,
      ...pending.filter((m) => !keys.has(m.clientMessageId)),
    ],
    latestKnownSeq: head,
    syncPending: direction === "before" ? state.syncPending : page.gap,
    viewMode: history ? "history" : "latest",
    pendingLatestMessageCount: history ? state.pendingLatestMessageCount : 0,
  }
}

export function restrictWindow(state: State, floor: number): State {
  const messages = state.messages.filter(
    (m) => m.deliveryStatus || m.seq >= floor
  )
  const confirmed = messages.filter((m) => !m.deliveryStatus)
  if (!confirmed.length || !state.page) {
    return { ...createConversationMessageState(), messages, loading: true }
  }
  const oldestSeq = confirmed[0].seq
  const newestSeq = confirmed[confirmed.length - 1].seq
  return {
    ...state,
    messages,
    loading: false,
    loadingBefore: false,
    loadingAfter: false,
    focus: confirmed.some((m) => m.id === state.focus?.messageId)
      ? state.focus
      : null,
    page: {
      ...state.page,
      oldestSeq,
      newestSeq,
      hasMoreBefore: oldestSeq > floor && state.page.hasMoreBefore,
    },
  }
}
