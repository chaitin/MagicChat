import { useEffect, useMemo } from "react"
import { toast } from "sonner"
import type { Client, Message, Page } from "@sdk"
import type {
  ClientConversationMessageState as State,
  ClientDataContextValue as Data,
  SendConversationMessageOptions,
} from "@/lib/client-data-context"
import {
  createConversationMessageState,
  mergeConversationMessages,
  messagePageLimit as limit,
} from "@/lib/client-data-state"
import { sdkError } from "./runtime"
import { isValidCardSendInput } from "@/lib/card-input"
import { toMessage, windowPage } from "./models"

type Update = (id: string, fn: (s: State) => State) => void
type WindowActions = Pick<
  Data,
  | "ensureConversationMessages"
  | "loadBeforeConversationMessages"
  | "loadAfterConversationMessages"
  | "returnToLatestConversationMessages"
  | "focusConversationMessage"
  | "registerConversationMessageView"
  | "sendConversationText"
  | "sendConversationMarkdown"
  | "sendConversationLink"
  | "sendConversationCard"
  | "sendConversationFile"
  | "sendConversationImage"
  | "sendConversationVideo"
  | "sendConversationVoice"
>

// React 只持有已打开窗口的展示快照，序号、已读和发送任务均由 SDK 决定。
export function mergeWindow(
  client: Client,
  state: State,
  page: Page,
  direction: "before" | "after" | "latest"
): State {
  const next = windowPage(client, page)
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
        state.pendingLatestMessageCount + head - state.latestKnownSeq,
    }
  }
  if (page.gap && direction !== "latest") return state
  const previous = state.messages.filter((m) => !m.deliveryStatus)
  if (page.gap && end > 0) {
    return {
      ...state,
      messages: [...previous, ...next.messages.filter((m) => m.deliveryStatus)],
    }
  }
  const incoming = next.messages.filter((m) => !m.deliveryStatus)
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
  if (direction === "latest" && page.gap) pageInfo.hasMoreAfter = true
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

// 独立工作区只能向主窗口交接分享内容，不能自行发送或创建消息窗口。
export function workspaceMessageActions(
  registerConversationMessageView: WindowActions["registerConversationMessageView"]
): WindowActions {
  function unavailable(): never {
    throw new Error("请在聊天主窗口操作")
  }
  return {
    registerConversationMessageView,
    ensureConversationMessages: unavailable,
    loadBeforeConversationMessages: unavailable,
    loadAfterConversationMessages: unavailable,
    returnToLatestConversationMessages: unavailable,
    focusConversationMessage: unavailable,
    sendConversationText: unavailable,
    sendConversationMarkdown: unavailable,
    sendConversationLink: unavailable,
    sendConversationCard: unavailable,
    sendConversationFile: unavailable,
    sendConversationImage: unavailable,
    sendConversationVideo: unavailable,
    sendConversationVoice: unavailable,
  }
}

type Views = { current: Record<string, State> }
type View = {
  stop: () => void
  refs: number
  version: number
  busy: boolean
  floor: number
}
export function useSdkChat(
  client: Client | undefined,
  update: Update,
  register: Data["registerConversationMessageView"],
  views: Views
) {
  const controller = useMemo(
    () => (client ? createWindows(client, update, register, views) : null),
    [client, update, register, views]
  )
  useEffect(() => controller?.listen(), [controller])
  return controller
}

function createWindows(
  client: Client,
  update: Update,
  register: Data["registerConversationMessageView"],
  views: Views
) {
  const windows = new Map<string, View>()
  let focusKey = 0
  function stop(id: string) {
    windows.get(id)?.stop()
    windows.delete(id)
  }
  function open(id: string) {
    const current = windows.get(id)
    if (current) return current
    const view = { stop: () => {}, refs: 0, version: 0, busy: false, floor: 1 }
    windows.set(id, view)
    update(id, (s) => ({ ...s, loading: !s.loaded, error: null }))
    watch(id, view)
    return view
  }
  function watch(id: string, view: View) {
    const floor = view.floor
    view.stop = client.messages.watch(
      { conversationId: id, limit },
      (page) => {
        if (windows.get(id) !== view || view.floor !== floor) return
        update(id, (s) => mergeWindow(client, s, page, "latest"))
      },
      (err) => {
        if (windows.get(id) === view && view.floor === floor)
          update(id, (s) => ({ ...s, loading: false, error: sdkError(err) }))
      }
    )
  }
  function setHistoryFloor(id: string, floor: number) {
    const view = windows.get(id)
    if (!view || floor === view.floor) return
    // 旧定位、翻页和订阅可能在权限变更后才返回，先使其失效再重新订阅。
    view.version++
    view.busy = false
    view.floor = floor
    view.stop()
    update(id, (s) => restrictWindow(s, floor))
    watch(id, view)
  }
  async function navigate(
    id: string,
    action: "before" | "after" | "latest" | "locate",
    target?: string
  ) {
    const view = open(id)
    const more = action === "before" || action === "after"
    if (more && view.busy) return
    const version = ++view.version
    const current = () => windows.get(id) === view && version === view.version
    view.busy = true
    try {
      if (more) {
        const state = views.current[id]
        if (
          !state?.page ||
          !(action === "before"
            ? state.page.hasMoreBefore
            : state.page.hasMoreAfter)
        )
          return
        const edge =
          action === "before"
            ? { beforeSeq: state.page.oldestSeq }
            : { afterSeq: state.page.newestSeq }
        update(id, (s) => ({
          ...s,
          loadingBefore: action === "before",
          loadingAfter: action === "after",
        }))
        const page = await client.messages.list({
          conversationId: id,
          limit,
          ...edge,
        })
        if (current() && page.gap) {
          toast.error("消息尚未补齐，请联网后重试")
          return
        }
        if (current()) update(id, (s) => mergeWindow(client, s, page, action))
      } else {
        update(id, (s) => ({
          ...s,
          loading: true,
          loadingBefore: false,
          loadingAfter: false,
          focus: null,
        }))
        const page = target
          ? await client.messages.locate({
              conversationId: id,
              messageId: target,
              before: limit - 1,
              after: limit,
            })
          : await client.messages.list({ conversationId: id, limit })
        if (!current()) return
        if (page.gap) {
          toast.error("消息尚未补齐，请联网后重试")
          return
        }
        const result = windowPage(client, page)
        const focus = target
          ? { messageId: target, requestKey: ++focusKey }
          : null
        update(id, (s) => ({
          ...createConversationMessageState(),
          ...result,
          focus,
          loaded: true,
          latestKnownSeq: Math.max(s.latestKnownSeq, result.page.newestSeq),
          viewMode: page.hasMoreAfter ? "history" : "latest",
        }))
      }
    } catch (e) {
      if (current())
        toast.error(target ? "无法定位消息，消息可能已不可见" : sdkError(e))
    } finally {
      if (current()) {
        view.busy = false
        update(id, (s) => ({
          ...s,
          loading: false,
          loadingBefore: false,
          loadingAfter: false,
        }))
      }
    }
  }
  async function accept(send: () => Promise<Message>) {
    try {
      return toMessage(client, await send())
    } catch (e) {
      toast.error(sdkError(e))
      return null
    }
  }
  function sender(type: "text" | "markdown" | "link") {
    return async (
      conversationId: string,
      value: string,
      o?: SendConversationMessageOptions
    ) => {
      const content = value.trim()
      if (!content) return null
      const body = type === "link" ? { type, url: content } : { type, content }
      return accept(() =>
        client.messages.send({
          conversationId,
          body,
          replyToMessageId: o?.replyToMessageId,
        })
      )
    }
  }
  const actions: WindowActions = {
    ensureConversationMessages: (id) => {
      open(id)
    },
    registerConversationMessageView: (id) => {
      const release = register(id)
      if (!id) return release
      const view = open(id)
      view.refs++
      return () => {
        release()
        if (--view.refs === 0 && windows.get(id) === view) {
          stop(id)
          update(id, createConversationMessageState)
        }
      }
    },
    focusConversationMessage: (id, target) =>
      navigate(id, "locate", target.messageId),
    loadBeforeConversationMessages: (id) => void navigate(id, "before"),
    loadAfterConversationMessages: (id) => void navigate(id, "after"),
    returnToLatestConversationMessages: (id) => void navigate(id, "latest"),
    sendConversationText: sender("text"),
    sendConversationMarkdown: sender("markdown"),
    sendConversationLink: sender("link"),
    async sendConversationCard(conversationId, card, options) {
      if (!conversationId || !isValidCardSendInput(card)) return null
      return accept(() =>
        client.messages.send({
          conversationId,
          replyToMessageId: options?.replyToMessageId,
          body:
            card.type === "entity_card"
              ? {
                  type: "entity_card",
                  entity_id: card.entityId.trim(),
                  entity_type: card.entityType,
                }
              : {
                  type: "card",
                  title: card.title.trim(),
                  description: card.description.trim(),
                  url: card.url.trim(),
                },
        })
      )
    },
    sendConversationFile: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendFile({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
        })
      ),
    sendConversationImage: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendImage({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
          caption: o?.caption,
          captionType: o?.captionType,
        })
      ),
    sendConversationVideo: (conversationId, source, o) =>
      accept(() =>
        client.messages.sendVideo({
          conversationId,
          source,
          replyToMessageId: o?.replyToMessageId,
          caption: o?.caption,
          captionType: o?.captionType,
        })
      ),
    sendConversationVoice: (conversationId, voice, o) =>
      accept(() =>
        client.messages.sendVoice({
          conversationId,
          source: voice.blob,
          name: "voice-message.webm",
          durationMs: voice.durationMS,
          transcript: voice.transcript,
          replyToMessageId: o?.replyToMessageId,
        })
      ),
  }
  function listen() {
    const off = client.subscribe((e) => {
      if (e.name === "conversations.changed")
        for (const id of e.data.removed) {
          stop(id)
          update(id, createConversationMessageState)
        }
      if (e.name !== "messages.changed") return
      const { conversationId: id, removedSeqs, ids } = e.data
      const view = windows.get(id)
      if (!view) return
      if (removedSeqs?.length)
        update(id, (s) => ({
          ...s,
          messages: s.messages.filter((m) => !removedSeqs.includes(m.seq)),
        }))
      // 最新页之外已加载的消息也可能被撤回。只回读与当前窗口重叠的行。
      const loaded = views.current[id]?.messages ?? []
      const changed = new Set(ids)
      for (const m of loaded) {
        if (!changed.has(m.id)) continue
        void client.messages
          .get(m.id)
          .then((row) => {
            if (windows.get(id) !== view) return
            update(id, (s) => ({
              ...s,
              messages: s.messages.flatMap((item) =>
                item.id !== m.id ? [item] : row ? [toMessage(client, row)] : []
              ),
            }))
          })
          .catch(() => {})
      }
    })
    return () => {
      off()
      for (const id of windows.keys()) stop(id)
    }
  }
  return { actions, listen, setHistoryFloor }
}
