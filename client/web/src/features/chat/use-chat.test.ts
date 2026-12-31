import { expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useConversationMessageRetention } from "@/hooks/use-conversation-message-retention"
import type { Client, DraftEditor, Message, Page } from "@sdk"
import { createConversationMessageState } from "@/lib/client-data-state"
import { mergeWindow, restrictWindow } from "./message-window"
import { messageSenders } from "./message-senders"
import { toMessage } from "@/sdk/messages"
import { useSdkChat } from "./use-chat"

const retry = vi.fn()

it("使用 SDK 已校验正文，但撤回消息不能通过投影恢复内容", () => {
  const row = page(1,1).messages[0]
  row.parsedBody = { type: "text", content: "已投影" }
  expect(toMessage(retry,row).body).toEqual(row.parsedBody)
  expect(toMessage(retry,{...row,revoked_at:"2026-01-01"}).body.type).toBe("revoked")
})

it("只提交相符的 SDK 草稿快照，过期请求不能回退到普通发送", async () => {
  const snapshot = { revision: 7, body: { text:"当前草稿", updatedAt:Date.now(), mentions:[],replyTarget:null } }
  const send = vi.fn(async (saved,compose) => ({...page(1,1).messages[0],body:compose(saved.body)}))
  const raw = vi.fn()
  const draftEditor={current:()=>snapshot,send} as unknown as DraftEditor
  const client = {messages:{send:raw}} as unknown as Client
  const actions=messageSenders(client,retry)
  const submit=(text:string)=>actions.sendConversationText("c",text,{draftEditor})
  expect(await submit("旧内容")).toBeNull()
  expect((await submit("当前草稿"))?.body).toEqual({type:"text",content:"当前草稿"})
  expect(raw).not.toHaveBeenCalled()
})

it("最后一个视图释放后，历史窗口只保留最近 300 条", () => {
  const { result } = renderHook(useConversationMessageRetention)
  const release = result.current.registerConversationMessageView("c")
  const state = mergeWindow(
    retry,
    createConversationMessageState(),
    page(1, 302),
    "latest"
  )
  expect(
    result.current.applyConversationMessageRetention("c", state).messages
  ).toHaveLength(302)
  release()
  const compact = result.current.applyConversationMessageRetention("c", state)
  expect(compact.messages).toHaveLength(300)
  expect(compact.messages[0].seq).toBe(3)
})

it("父会话的 SDK 更新直接展示话题回复，无需打开话题窗口", () => {
  const tail = page(1, 1)
  const state = mergeWindow(
    retry,
    createConversationMessageState(),
    tail,
    "latest"
  )
  Object.assign(tail.messages[0], {
    topic: {
      conversation_id: "t",
      recent_replies: [
        {
          id: "r",
          summary: "回复",
          created_at: "2026-01-01",
          sender: { id: "u", type: "user" },
        },
      ],
    },
  })
  const next = mergeWindow(retry, state, tail, "latest")
  expect(next.messages).toHaveLength(1)
  expect(next.messages[0].topic?.recentReplies).toMatchObject([
    { id: "r", summary: "回复" },
  ])
})

it("同一窗口的重复翻页只查询一次，关闭后不应用迟到页面", async () => {
  let resolve!: (value: Page) => void
  const list = vi.fn(
    () =>
      new Promise<Page>((done) => {
        resolve = done
      })
  )
  const stop = vi.fn()
  const sdk = {
    subscribe: () => vi.fn(),
    messages: { watch: () => stop, list },
  } as unknown as Client
  const views = {
    current: {
      c: mergeWindow(
        retry,
        createConversationMessageState(),
        page(21, 40),
        "latest"
      ),
    },
  }
  const { result } = renderHook(() =>
    useSdkChat(
      sdk,
      (_, fn) => {
        views.current.c = fn(views.current.c)
      },
      () => vi.fn(),
      views
    )
  )
  const actions = result.current!.actions
  const release = actions.registerConversationMessageView("c")
  actions.loadBeforeConversationMessages("c")
  actions.loadBeforeConversationMessages("c")
  expect(list).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ conversationId: "c", beforeSeq: 21 })
  )
  release()
  resolve(page(1, 20))
  await list.mock.results[0].value
  expect(stop).toHaveBeenCalledOnce()
  expect(views.current.c.messages).toEqual([])
})

it("权限收缩后忽略旧订阅和迟到的定位结果，自动恢复可见尾页", async () => {
  const callbacks: Array<(p: Page) => void> = []
  let resolve!: (value: Page) => void
  const request = new Promise<Page>((done) => {
    resolve = done
  })
  const sdk = {
    subscribe: () => () => {},
    messages: {
      watch: (_: unknown, cb: (p: Page) => void) => {
        callbacks.push(cb)
        return () => {}
      },
      locate: () => request,
    },
  } as unknown as Client
  const views = { current: { c: createConversationMessageState() } }
  const { result, unmount } = renderHook(() =>
    useSdkChat(
      sdk,
      (_, fn) => {
        views.current.c = fn(views.current.c)
      },
      () => vi.fn(),
      views
    )
  )
  const controller = result.current!
  const release = controller.actions.registerConversationMessageView("c")
  callbacks[0](page(81, 100))
  const pending = controller.actions.focusConversationMessage("c", {
    messageId: "90",
  })
  controller.setHistoryFloor("c", 200)
  callbacks[1](page(200, 219))
  callbacks[0](page(81, 100))
  resolve(page(81, 100, true))
  await pending
  expect(views.current.c.page).toMatchObject({ oldestSeq: 200, newestSeq: 219 })
  expect(views.current.c.focus).toBeNull()
  release()
  unmount()
})
function page(first: number, last: number, more = false): Page {
  return {
    gap: false,
    hasMoreAfter: more,
    hasMoreBefore: first > 1,
    sourceMessage: null,
    messages: Array.from({ length: last - first + 1 }, (_, i) => {
      const seq = first + i
      return {
        id: String(seq),
        seq,
        conversation_id: "c",
        created_at: "2026-01-01",
        sendStatus: "sent",
        sender: { id: "u", type: "user" },
        body: { type: "text", content: String(seq) },
      } as unknown as Message
    }),
  }
}
const start = mergeWindow(
  retry,
  createConversationMessageState(),
  page(81, 100),
  "latest"
)

it("HTTP 校准在途时立即展示 WS 已入库行，保留翻页记录且补齐后不重复", () => {
  const delayed = { ...page(82, 101), gap: true }
  const pushed = mergeWindow(retry, start, delayed, "latest")
  expect(pushed.page?.newestSeq).toBe(101)
  expect(pushed.syncPending).toBe(true)
  expect(pushed.messages.at(-1)?.seq).toBe(101)
  const older = mergeWindow(retry, pushed, page(61, 80), "before")
  expect(older.syncPending).toBe(true)
  const completed = mergeWindow(retry, older, page(82, 101), "latest")
  expect(completed.syncPending).toBe(false)
  expect(completed.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 41 }, (_, i) => i + 61)
  )
  const history = mergeWindow(
    retry,
    { ...start, viewMode: "history" },
    delayed,
    "latest"
  )
  expect(history.messages.at(-1)?.seq).toBe(100)
  expect(history.pendingLatestMessageCount).toBe(1)
})

it("从 3 跳到 35 的推送不能越过未补齐的区间，后翻从 3 继续而不是从 35 继续", () => {
  const first = page(1, 3)
  let state = mergeWindow(
    retry,
    createConversationMessageState(),
    first,
    "latest"
  )
  const jump = {
    ...first,
    gap: true,
    messages: [...first.messages, ...page(35, 35).messages],
  }
  state = mergeWindow(retry, state, jump, "latest")
  expect(state.syncPending).toBe(true)
  expect(state.page?.newestSeq).toBe(3)
  state = mergeWindow(retry, state, page(16, 35), "latest")
  expect(state.viewMode).toBe("history")
  expect(state.page).toMatchObject({ newestSeq: 3, hasMoreAfter: true })
  expect(state.pendingLatestMessageCount).toBe(32)
  state = mergeWindow(retry, state, page(4, 23, true), "after")
  expect(state.viewMode).toBe("history")
  state = mergeWindow(retry, state, page(24, 35), "after")
  expect(state.viewMode).toBe("latest")
  expect(state.syncPending).toBe(false)
  expect(state.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 35 }, (_, i) => i + 1)
  )
})

it("跨页补同步结束后只从本地衔接一次，不需要自己发送或切换会话", async () => {
  const list = vi.fn(async () => page(4, 35))
  let push!: (value: Page) => void
  const client = {
    subscribe: () => () => {},
    messages: {
      list,
      watch: (_: unknown, cb: (value: Page) => void) => {
        push = cb
        return () => {}
      },
    },
  } as unknown as Client
  const views = { current: { c: createConversationMessageState() } }
  const hook = renderHook(() =>
    useSdkChat(
      client,
      (_, fn) => {
        views.current.c = fn(views.current.c)
      },
      () => () => {},
      views
    )
  )
  const chat = hook.result.current!
  const release = chat.actions.registerConversationMessageView("c")
  try {
    const first = page(1, 3)
    push(first)
    chat.reconcile("c", 3, views.current.c)
    push({
      ...first,
      gap: true,
      messages: [...first.messages, ...page(35, 35).messages],
    })
    chat.reconcile("c", 35, views.current.c)
    expect(list).not.toHaveBeenCalled()
    push(page(16, 35))
    chat.reconcile("c", 35, views.current.c)
    chat.reconcile("c", 35, views.current.c)
    expect(list).toHaveBeenCalledExactlyOnceWith({
      conversationId: "c",
      afterSeq: 3,
      limit: 100,
      localOnly: true,
    })
    await list.mock.results[0].value
    expect(views.current.c.messages.map((m) => m.seq)).toEqual(
      Array.from({ length: 35 }, (_, i) => i + 1)
    )
    expect(views.current.c.viewMode).toBe("latest")
    expect(views.current.c.syncPending).toBe(false)
  } finally {
    release()
    hook.unmount()
  }
})

it("临时断档只追加连续部分，SDK 确认的稀疏序号不阻塞最新页", () => {
  const partial = page(100, 104)
  partial.messages = partial.messages.filter((row) => row.seq !== 103)
  const pushed = mergeWindow(retry, start, { ...partial, gap: true }, "latest")
  expect(pushed.messages.at(-1)?.seq).toBe(102)
  expect(pushed.syncPending).toBe(true)
  const complete = mergeWindow(retry, pushed, partial, "latest")
  expect(complete.messages.at(-1)?.seq).toBe(104)
  expect(complete.viewMode).toBe("latest")
  expect(complete.syncPending).toBe(false)
})

it("只有会话摘要推进时补读最新消息；历史页或已退出的窗口不补拉", async () => {
  vi.useFakeTimers()
  const list = vi.fn(async () => page(82, 101))
  const sync = vi.fn()
  const sdk = {
    subscribe: () => () => {},
    messages: { list, watch: () => () => {} },
    sync,
    state: {
      current: () => ({
        online: true,
        connection: "ready",
        lifecycle: "active",
      }),
    },
  } as unknown as Client
  const views = { current: { c: start } }
  const hook = renderHook(() =>
    useSdkChat(
      sdk,
      (_, apply) => {
        views.current.c = apply(views.current.c)
      },
      () => () => {},
      views
    )
  )
  try {
    const chat = hook.result.current!
    const release = chat.actions.registerConversationMessageView("c")
    chat.reconcile("c", 101, start)
    await vi.advanceTimersByTimeAsync(500)
    expect(views.current.c.messages.at(-1)?.seq).toBe(101)
    chat.reconcile("c", 102, { ...start, viewMode: "history" })
    await vi.advanceTimersByTimeAsync(1000)
    chat.reconcile("c", 102, views.current.c)
    release()
    await vi.advanceTimersByTimeAsync(1000)
    expect(list).toHaveBeenCalledTimes(1)
    expect(sync).not.toHaveBeenCalled()
  } finally {
    hook.unmount()
    vi.useRealTimers()
  }
})

it("权限收缩仅保留可见行，清除失效的定位和加载状态", () => {
  const state = restrictWindow(
    {
      ...start,
      focus: { messageId: "81", requestKey: 1 },
      loadingBefore: true,
    },
    95
  )
  expect(state.page).toMatchObject({
    oldestSeq: 95,
    newestSeq: 100,
    hasMoreBefore: false,
  })
  expect(state.messages).toHaveLength(6)
  expect(state.focus).toBeNull()
  expect(state.loadingBefore).toBe(false)
})

it("历史整页失效后重建最新页，待发消息不充当分页锚点", () => {
  const pending = {
    ...start.messages[0],
    id: "local:1",
    seq: 0,
    deliveryStatus: "sending" as const,
  }
  const state = restrictWindow(
    {
      ...start,
      viewMode: "history",
      messages: [...start.messages, pending],
      pendingLatestMessageCount: 30,
    },
    200
  )
  expect(state).toMatchObject({
    page: null,
    loading: true,
    viewMode: "latest",
    pendingLatestMessageCount: 0,
    messages: [pending],
  })
  const fresh = mergeWindow(retry, state, page(200, 219), "latest")
  expect(fresh.page).toMatchObject({ oldestSeq: 200, newestSeq: 219 })
  expect(fresh.messages).toHaveLength(20)
})

it("重连尾页跳过百条消息时沿原窗口补页，补齐前不恢复自动已读", () => {
  let state = mergeWindow(retry, start, page(201, 220), "latest")
  expect(state.page).toMatchObject({ newestSeq: 100, hasMoreAfter: true })
  expect(state.messages).toHaveLength(20)
  for (let seq = 101; seq <= 201; seq += 20) {
    expect(state.viewMode).toBe("history")
    state = mergeWindow(retry, state, page(seq, seq + 19, seq < 201), "after")
  }
  expect(state.viewMode).toBe("latest")
  expect(state.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 140 }, (_, i) => 81 + i)
  )
})

it("补页期间收到更新的尾页时，旧请求不能提前结束历史模式", () => {
  const state = mergeWindow(retry, start, page(131, 150), "latest")
  expect(mergeWindow(retry, state, page(101, 120), "after").viewMode).toBe(
    "history"
  )
  expect(
    mergeWindow(retry, state, { ...page(131, 150), gap: true }, "after")
  ).toBe(state)
  expect(mergeWindow(retry, start, page(101, 120), "latest").viewMode).toBe(
    "latest"
  )
})

it("本地受理不推进序号，失败后复用 SDK 原键重试", async () => {
  const local = {
    ...page(1, 1).messages[0],
    localId: 42,
    client_message_id: "key",
    localCreatedAt: 123,
    sendStatus: "sending",
  }
  const send = vi.fn().mockResolvedValue(local)
  const actions = messageSenders(
    { messages: { send } } as unknown as Client,
    retry
  )
  expect(await actions.sendConversationText("c", "  ")).toBeNull()
  expect(
    await actions.sendConversationText("c", " hello ", {
      replyToMessageId: "q",
    })
  ).toMatchObject({ id: "local:42", seq: 0, deliveryStatus: "sending" })
  expect(send).toHaveBeenCalledExactlyOnceWith({
    conversationId: "c",
    body: { type: "text", content: "hello" },
    replyToMessageId: "q",
  })
  const tail = page(81, 100)
  tail.messages.push({ ...local, sendStatus: "failed" } as Message)
  const state = mergeWindow(retry, start, tail, "latest")
  expect(state.page?.newestSeq).toBe(100)
  state.messages.at(-1)?.retry?.()
  expect(retry).toHaveBeenCalledExactlyOnceWith(42)
})
