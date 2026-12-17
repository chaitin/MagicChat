import { expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { Client, Message, Page } from "@sdk"
import { createConversationMessageState } from "@/lib/client-data-state"
import { mergeWindow, restrictWindow, useSdkChat } from "./use-chat"

const client = {} as Client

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
        client,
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
  client,
  createConversationMessageState(),
  page(81, 100),
  "latest"
)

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
  const fresh = mergeWindow(client, state, page(200, 219), "latest")
  expect(fresh.page).toMatchObject({ oldestSeq: 200, newestSeq: 219 })
  expect(fresh.messages).toHaveLength(20)
})

it("重连尾页跳过百条消息时沿原窗口补页，补齐前不恢复自动已读", () => {
  let state = mergeWindow(client, start, page(201, 220), "latest")
  expect(state.page).toMatchObject({ newestSeq: 100, hasMoreAfter: true })
  expect(state.messages).toHaveLength(20)
  for (let seq = 101; seq <= 201; seq += 20) {
    expect(state.viewMode).toBe("history")
    state = mergeWindow(client, state, page(seq, seq + 19, seq < 201), "after")
  }
  expect(state.viewMode).toBe("latest")
  expect(state.messages.map((m) => m.seq)).toEqual(
    Array.from({ length: 140 }, (_, i) => 81 + i)
  )
})

it("补页期间收到更新的尾页时，旧请求不能提前结束历史模式", () => {
  const state = mergeWindow(client, start, page(131, 150), "latest")
  expect(mergeWindow(client, state, page(101, 120), "after").viewMode).toBe(
    "history"
  )
  expect(
    mergeWindow(client, state, { ...page(131, 150), gap: true }, "after")
  ).toBe(state)
  expect(mergeWindow(client, start, page(101, 120), "latest").viewMode).toBe(
    "latest"
  )
})
