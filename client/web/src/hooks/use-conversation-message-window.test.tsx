import * as React from "react"
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { ClientMessage, ClientMessageList } from "@/lib/client-data-api"
import type { ClientConversationMessageState } from "@/lib/client-data-context"
import { createConversationMessageState } from "@/lib/client-data-state"
import { useConversationMessageWindow } from "@/hooks/use-conversation-message-window"

const mocks = vi.hoisted(() => ({
  listConversationMessages: vi.fn(),
}))

vi.mock("@/lib/client-data-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client-data-api")>()
  return {
    ...actual,
    listConversationMessages: mocks.listConversationMessages,
  }
})

describe("useConversationMessageWindow", () => {
  beforeEach(() => {
    mocks.listConversationMessages.mockReset()
  })

  it("后台最新页刷新保留缓存展示，并使用预算指定的请求上限", async () => {
    const pending = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockReturnValue(pending.promise)
    const { result } = renderHook(useMessageWindowHarness)
    const cached = createPage(181, 200, true, false)
    act(() => result.current.updateState((state) => ({ ...state, loaded: true, messages: cached.messages, page: cached.page })))
    let request: Promise<void> | undefined
    act(() => { request = result.current.actions.returnToLatestConversationMessages("conversation-1", { quiet: true, limit: 3 }) })
    expect(result.current.state.loaded).toBe(true)
    expect(result.current.state.loading).toBe(false)
    expect(result.current.state.messages).toEqual(cached.messages)
    expect(mocks.listConversationMessages).toHaveBeenCalledWith("conversation-1", { limit: 3 })
    await act(async () => { pending.resolve(createPage(198, 200, true, false)); await request })
    expect(result.current.state.messages.at(-1)?.seq).toBe(200)
  })

  it("focuses a cached quoted message without refetching the window", async () => {
    const { result } = renderHook(useMessageWindowHarness)
    const cached = createPage(181, 200, true, false)
    act(() =>
      result.current.updateState((state) => ({
        ...state,
        loaded: true,
        messages: cached.messages,
        page: cached.page,
      }))
    )
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-190",
        beforeSeq: 200,
      })
    )
    expect(mocks.listConversationMessages).not.toHaveBeenCalled()
    expect(result.current.state.focus?.messageId).toBe("message-190")
    expect(result.current.state.messages).toEqual(cached.messages)
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-190",
        seq: 190,
      })
    )
    expect(mocks.listConversationMessages).not.toHaveBeenCalled()
    expect(result.current.state.focus?.requestKey).toBe(2)
  })

  it("finds an uncached quoted message by paging backwards then loads its focused window", async () => {
    mocks.listConversationMessages.mockImplementation(
      (_id: string, options: { beforeSeq?: number; afterSeq?: number }) => {
        if (options.beforeSeq === 81)
          return Promise.resolve(createPage(61, 80, true, true))
        if (options.beforeSeq === 61)
          return Promise.resolve(createPage(41, 60, true, true))
        if (options.beforeSeq === 51)
          return Promise.resolve(createPage(31, 50, true, true))
        if (options.afterSeq === 50)
          return Promise.resolve(createPage(51, 70, true, true))
        throw new Error("unexpected page")
      }
    )
    const { result } = renderHook(useMessageWindowHarness)
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        beforeSeq: 81,
      })
    )
    expect(result.current.state.messages.map((message) => message.seq)).toEqual(
      createPage(31, 70, true, true).messages.map((message) => message.seq)
    )
    expect(result.current.state.focus?.messageId).toBe("message-50")
    expect(
      mocks.listConversationMessages.mock.calls.map(
        ([, options]) => options.beforeSeq ?? `after:${options.afterSeq}`
      )
    ).toEqual([81, 61, 51, "after:50"])
  })

  it("stops an obsolete quoted-message search after returning to latest", async () => {
    const old = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockImplementation(
      (_id: string, options: { beforeSeq?: number }) =>
        options.beforeSeq
          ? old.promise
          : Promise.resolve(createPage(181, 200, true, false))
    )
    const { result } = renderHook(useMessageWindowHarness)
    let pending!: Promise<void>
    act(() => {
      pending = result.current.actions.focusConversationMessage(
        "conversation-1",
        { messageId: "message-50", beforeSeq: 81 }
      )
    })
    act(() =>
      void result.current.actions.returnToLatestConversationMessages(
        "conversation-1"
      )
    )
    await act(async () => {
      old.resolve(createPage(41, 60, true, true))
      await pending
    })
    expect(result.current.state.viewMode).toBe("latest")
    expect(result.current.state.focus).toBeNull()
    expect(mocks.listConversationMessages).toHaveBeenCalledTimes(2)
  })

  it("opens a focused history window and pages in both directions", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.beforeSeq === 31) {
          return Promise.resolve(createPage(11, 30, true, true))
        }
        if (options.afterSeq === 70) {
          return Promise.resolve(createPage(71, 90, true, true))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)

    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )

    expect(result.current.state.viewMode).toBe("history")
    expect(result.current.state.messages[0]?.seq).toBe(31)
    expect(result.current.state.messages.at(-1)?.seq).toBe(70)
    expect(result.current.state.focus?.messageId).toBe("message-50")

    act(() =>
      result.current.actions.loadBeforeConversationMessages("conversation-1")
    )
    await waitFor(() => expect(result.current.state.loadingBefore).toBe(false))
    expect(result.current.state.messages[0]?.seq).toBe(11)

    act(() =>
      result.current.actions.loadAfterConversationMessages("conversation-1")
    )
    await waitFor(() => expect(result.current.state.loadingAfter).toBe(false))
    expect(result.current.state.messages.at(-1)?.seq).toBe(90)
    expect(result.current.state.viewMode).toBe("history")
  })

  it("catches up a changed conversation through every page up to its snapshot seq", async () => {
    mocks.listConversationMessages.mockImplementation(
      (_id: string, options: { afterSeq?: number }) => {
        const afterSeq = options.afterSeq ?? 0
        const end = Math.min(afterSeq + 20, 61)
        return Promise.resolve(createPage(afterSeq + 1, end, true, end < 61))
      }
    )
    const { result } = renderHook(() => useMessageWindowHarness(61))
    const initial = createPage(1, 20, false, true)
    act(() =>
      result.current.updateState((state) => ({
        ...state,
        loaded: true,
        messages: initial.messages,
        page: initial.page,
      }))
    )
    await act(() =>
      result.current.actions.syncAfterConversationMessages(
        "conversation-1",
        20,
        61
      )
    )
    await waitFor(() =>
      expect(result.current.state.messages.at(-1)?.seq).toBe(61)
    )
    expect(
      mocks.listConversationMessages.mock.calls.map(
        ([, options]) => options.afterSeq
      )
    ).toEqual([20, 40, 60])
  })

  it("replaces the history window when returning to latest messages", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.beforeSeq === undefined && options.afterSeq === undefined) {
          return Promise.resolve(createPage(181, 200, true, false))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )

    act(() =>
      void result.current.actions.returnToLatestConversationMessages(
        "conversation-1"
      )
    )
    await waitFor(() => expect(result.current.state.loading).toBe(false))

    expect(result.current.state.viewMode).toBe("latest")
    expect(result.current.state.focus).toBeNull()
    expect(result.current.state.messages[0]?.seq).toBe(181)
    expect(result.current.state.messages.at(-1)?.seq).toBe(200)
  })

  it("falls back to latest messages when the target is no longer available", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 49, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.beforeSeq === undefined && options.afterSeq === undefined) {
          return Promise.resolve(createPage(181, 200, true, false))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)

    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )
    await waitFor(() => expect(result.current.state.loading).toBe(false))

    expect(result.current.state.viewMode).toBe("latest")
    expect(result.current.state.focus).toBeNull()
    expect(result.current.state.messages[0]?.seq).toBe(181)
  })

  it("does not start a latest-page request while opening a focused window", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)

    await act(async () => {
      const focusRequest = result.current.actions.focusConversationMessage(
        "conversation-1",
        { messageId: "message-50", seq: 50 }
      )
      result.current.actions.ensureConversationMessages("conversation-1")
      await focusRequest
    })

    expect(mocks.listConversationMessages).toHaveBeenCalledTimes(2)
    expect(mocks.listConversationMessages).not.toHaveBeenCalledWith(
      "conversation-1",
      { limit: 20 }
    )
  })

  it("ignores an in-flight message response after account requests are invalidated", async () => {
    const stalePage = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockReturnValue(stalePage.promise)
    const { result } = renderHook(useMessageWindowHarness)

    act(() =>
      void result.current.actions.ensureConversationMessages("conversation-1")
    )
    act(() => {
      result.current.actions.invalidateConversationMessageRequests()
      result.current.updateState(() => ({
        ...createConversationMessageState(),
        loaded: true,
        messages: [createMessage(300)],
      }))
    })
    await act(async () => {
      stalePage.resolve(createPage(1, 20, false, false))
      await stalePage.promise
    })

    expect(result.current.state.messages.map((message) => message.seq)).toEqual(
      [300]
    )
  })

  it("deduplicates concurrent requests for newer history messages", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.afterSeq === 70) {
          return Promise.resolve(createPage(71, 90, true, true))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )

    act(() => {
      result.current.actions.loadAfterConversationMessages("conversation-1")
      result.current.actions.loadAfterConversationMessages("conversation-1")
    })
    await waitFor(() => expect(result.current.state.loadingAfter).toBe(false))

    expect(
      mocks.listConversationMessages.mock.calls.filter(
        ([, options]) => options.afterSeq === 70
      )
    ).toHaveLength(1)
  })

  it("deduplicates concurrent requests for older history messages", async () => {
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.beforeSeq === 31) {
          return Promise.resolve(createPage(11, 30, true, true))
        }
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )

    act(() => {
      result.current.actions.loadBeforeConversationMessages("conversation-1")
      result.current.actions.loadBeforeConversationMessages("conversation-1")
    })
    await waitFor(() => expect(result.current.state.loadingBefore).toBe(false))

    expect(
      mocks.listConversationMessages.mock.calls.filter(
        ([, options]) => options.beforeSeq === 31
      )
    ).toHaveLength(1)
  })

  it("keeps realtime messages received while returning to latest", async () => {
    const latestPage = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockReturnValue(latestPage.promise)
    const { result } = renderHook(useMessageWindowHarness)

    act(() =>
      void result.current.actions.returnToLatestConversationMessages(
        "conversation-1"
      )
    )
    act(() => {
      result.current.updateState((currentState) => ({
        ...currentState,
        latestKnownSeq: 201,
        messages: [createMessage(201)],
      }))
    })
    await act(async () => {
      latestPage.resolve(createPage(181, 200, true, false))
      await latestPage.promise
    })
    await waitFor(() => expect(result.current.state.loading).toBe(false))

    expect(result.current.state.messages.at(-1)?.seq).toBe(201)
    expect(result.current.state.page?.newestSeq).toBe(201)
  })

  it("stays in history when a new message arrives during focused loading", async () => {
    const beforePage = createDeferred<ClientMessageList>()
    const afterPage = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 181) return beforePage.promise
        if (options.afterSeq === 180) return afterPage.promise
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(useMessageWindowHarness)
    let focusRequest: Promise<void>

    act(() => {
      focusRequest = result.current.actions.focusConversationMessage(
        "conversation-1",
        { messageId: "message-180", seq: 180 }
      )
    })
    act(() => {
      result.current.updateState((currentState) => ({
        ...currentState,
        latestKnownSeq: 201,
        pendingLatestMessageCount: 1,
      }))
    })
    await act(async () => {
      beforePage.resolve(createPage(161, 180, true, true))
      afterPage.resolve(createPage(181, 200, true, false))
      await focusRequest
    })

    expect(result.current.state.viewMode).toBe("history")
    expect(result.current.state.page?.hasMoreAfter).toBe(true)
    expect(result.current.state.pendingLatestMessageCount).toBe(1)
  })

  it("stays in history when a new message arrives during newer pagination", async () => {
    const newerPage = createDeferred<ClientMessageList>()
    mocks.listConversationMessages.mockImplementation(
      (
        _conversationId: string,
        options: { afterSeq?: number; beforeSeq?: number }
      ) => {
        if (options.beforeSeq === 51) {
          return Promise.resolve(createPage(31, 50, true, true))
        }
        if (options.afterSeq === 50) {
          return Promise.resolve(createPage(51, 70, true, true))
        }
        if (options.afterSeq === 70) return newerPage.promise
        throw new Error(`unexpected options: ${JSON.stringify(options)}`)
      }
    )
    const { result } = renderHook(() => useMessageWindowHarness(90))
    await act(() =>
      result.current.actions.focusConversationMessage("conversation-1", {
        messageId: "message-50",
        seq: 50,
      })
    )

    act(() =>
      result.current.actions.loadAfterConversationMessages("conversation-1")
    )
    act(() => {
      result.current.updateState((currentState) => ({
        ...currentState,
        latestKnownSeq: 91,
        pendingLatestMessageCount: 1,
      }))
    })
    await act(async () => {
      newerPage.resolve(createPage(71, 90, true, false))
      await newerPage.promise
    })

    expect(result.current.state.viewMode).toBe("history")
    expect(result.current.state.page?.hasMoreAfter).toBe(true)
    expect(result.current.state.pendingLatestMessageCount).toBe(1)
  })
})

function useMessageWindowHarness(latestConversationSeq = 200) {
  const [states, setStates] = React.useState<
    Record<string, ClientConversationMessageState>
  >({})
  const statesRef = React.useRef(states)
  React.useLayoutEffect(() => {
    statesRef.current = states
  }, [states])
  const updateConversationMessageState = React.useCallback(
    (
      conversationId: string,
      updater: (
        state: ClientConversationMessageState
      ) => ClientConversationMessageState
    ) => {
      setStates((current) => ({
        ...current,
        [conversationId]: updater(
          current[conversationId] ?? createConversationMessageState()
        ),
      }))
    },
    []
  )
  const actions = useConversationMessageWindow({
    conversationMessageStates: states,
    conversationMessageStatesRef: statesRef,
    getConversationLatestSeq: () => latestConversationSeq,
    rememberConversationMessage: vi.fn(),
    updateConversationMessageState,
  })
  return {
    actions,
    state: states["conversation-1"] ?? createConversationMessageState(),
    updateState: (
      updater: (
        state: ClientConversationMessageState
      ) => ClientConversationMessageState
    ) => updateConversationMessageState("conversation-1", updater),
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function createPage(
  firstSeq: number,
  lastSeq: number,
  hasMoreBefore: boolean,
  hasMoreAfter: boolean
): ClientMessageList {
  const messages = Array.from({ length: lastSeq - firstSeq + 1 }, (_, index) =>
    createMessage(firstSeq + index)
  )
  return {
    messages,
    page: {
      hasMoreAfter,
      hasMoreBefore,
      limit: 20,
      newestSeq: lastSeq,
      oldestSeq: firstSeq,
    },
  }
}

function createMessage(seq: number): ClientMessage {
  return {
    body: { content: `message-${seq}`, type: "text" },
    clientMessageId: "",
    conversationId: "conversation-1",
    createdAt: new Date(2026, 6, 1, 0, seq).toISOString(),
    id: `message-${seq}`,
    reactionVersion: 0,
    reactions: [],
    sender: { id: "user-1", type: "user" },
    seq,
  }
}

it("a delayed HTTP refresh cannot reopen a meeting card updated while it was in flight", async () => {
  const pending = createDeferred<ClientMessageList>()
  mocks.listConversationMessages.mockReturnValue(pending.promise)
  const { result } = renderHook(useMessageWindowHarness)
  const page = createPage(1, 20, false, false)
  const rtc = { session_id: "11111111-1111-4111-8111-111111111111", purpose: "meeting_started", version: 1, kind: "meeting" as const, media_mode: "video" as const }
  const started: ClientMessage = { ...page.messages[0], body: { type: "card", title: "会议", description: "开始", url: "/meetings/" + rtc.session_id, rtc } }
  const ended: ClientMessage = { ...started, body: { ...started.body as Extract<ClientMessage["body"], { type: "card" }>, rtc: { ...rtc, purpose: "session_ended", version: 2, duration_seconds: 125 } } }
  const stale = { ...page, messages: [started, ...page.messages.slice(1)] }
  act(() => result.current.updateState((state) => ({ ...state, loaded: true, messages: stale.messages, page: stale.page })))
  let request: Promise<void> | undefined
  act(() => { request = result.current.actions.returnToLatestConversationMessages("conversation-1", { quiet: true }) })
  act(() => result.current.updateState((state) => ({ ...state, messages: [ended, ...state.messages.slice(1)] })))
  await act(async () => { pending.resolve(stale); await request })
  expect(result.current.state.messages[0].body).toEqual(ended.body)
})
