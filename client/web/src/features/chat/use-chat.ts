import { useEffect, useMemo } from "react"
import { toast } from "sonner"
import type { Client, Page } from "@sdk"
import { createMessageTail } from "../../../../shared/message-tail"
import type {
  ClientConversationMessageState as State,
  ClientDataContextValue as Data,
} from "@/lib/client-data-context"
import {
  createConversationMessageState,
  messagePageLimit as limit,
} from "@/lib/client-data-state"
import { sdkError } from "@/sdk/errors"
import { messageSenders, type SendActions } from "./message-senders"
import { mergeWindow, restrictWindow } from "./message-window"
import { toMessage, windowPage } from "@/sdk/messages"

type Update = (id: string, fn: (s: State) => State) => void
type WindowActions = Pick<
  Data,
  | "ensureConversationMessages"
  | "loadBeforeConversationMessages"
  | "loadAfterConversationMessages"
  | "returnToLatestConversationMessages"
  | "focusConversationMessage"
  | "registerConversationMessageView"
> &
  SendActions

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
    forwardConversationMessages: unavailable,
    sendConversationMarkdown: unavailable,
    sendConversationLink: unavailable,
    sendConversationCard: unavailable,
    sendConversationFile: unavailable,
    sendConversationImage: unavailable,
    sendConversationSticker: unavailable,
    sendConversationVideo: unavailable,
    sendConversationVoice: unavailable,
  }
}

type Views = { current: Record<string, State> }
type View = {
  tail?: ReturnType<typeof createMessageTail<Page>>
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
  function retry(localId: number) {
    void client.messages
      .retry(localId)
      .catch((error) => toast.error(sdkError(error)))
  }
  let focusKey = 0
  function stop(id: string) {
    windows.get(id)?.tail?.close()
    windows.get(id)?.stop()
    windows.delete(id)
  }
  function open(id: string) {
    const current = windows.get(id)
    if (current) return current
    const view: View = {
      stop: () => {},
      refs: 0,
      version: 0,
      busy: false,
      floor: 1,
    }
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
        update(id, (s) => mergeWindow(retry, s, page, "latest"))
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
    view.tail?.close()
    view.tail = undefined
    view.stop()
    update(id, (s) => restrictWindow(s, floor))
    watch(id, view)
  }
  function reconcile(id: string, lastSeq: number, state: State) {
    const view = windows.get(id)
    if (!view) return
    if (
      state.viewMode !== "latest" ||
      !state.page ||
      state.loading ||
      state.error
    ) {
      // 最新页由临时断档转为跨页时，从原游标补读一次本地库。手动定位没有活跃的尾页检查器。
      const bridge =
        view.tail && state.syncPending && state.viewMode === "history"
      view.tail?.close()
      view.tail = undefined
      if (bridge) void navigate(id, "after", undefined, true)
      return
    }
    view.tail ??= createMessageTail<Page>(
      client,
      id,
      () => limit,
      (page) => {
        if (windows.get(id) !== view) return
        update(id, (s) =>
          s.viewMode === "latest" ? mergeWindow(retry, s, page, "latest") : s
        )
      }
    )
    // 已收到的跳序行由 SDK 校准，不能反复用同一份未补齐的本地快照触发补读。
    view.tail.update(
      lastSeq < view.floor ? 0 : lastSeq,
      state.syncPending ? state.latestKnownSeq : state.page.newestSeq
    )
  }
  async function navigate(
    id: string,
    action: "before" | "after" | "latest" | "locate",
    target?: string,
    localBridge = false
  ) {
    const view = open(id)
    const more = action === "before" || action === "after"
    if (!more) {
      view.tail?.close()
      view.tail = undefined
    }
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
          ...(localBridge ? { limit: 100, localOnly: true } : { limit }),
          ...edge,
        })
        if (current() && page.gap) {
          if (!localBridge) toast.error("消息尚未补齐，请联网后重试")
          return
        }
        if (current()) update(id, (s) => mergeWindow(retry, s, page, action))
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
        const result = windowPage(retry, page)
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
      if (current() && !localBridge)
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
    ...messageSenders(client, retry),
  }
  function listen() {
    let hiddenAt: number | undefined
    function away() {
      hiddenAt ??= Date.now()
    }
    function visibility() {
      if (document.visibilityState !== "visible") return away()
      if (hiddenAt !== undefined && Date.now() - hiddenAt >= 25000) {
        for (const view of windows.values()) if (view.refs) view.tail?.resume()
      }
      hiddenAt = undefined
    }
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("blur", away)
    window.addEventListener("focus", visibility)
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
                item.id !== m.id ? [item] : row ? [toMessage(retry, row)] : []
              ),
            }))
          })
          .catch(() => {})
      }
    })
    return () => {
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("blur", away)
      window.removeEventListener("focus", visibility)
      off()
      for (const id of windows.keys()) stop(id)
    }
  }
  return { actions, listen, setHistoryFloor, reconcile }
}
