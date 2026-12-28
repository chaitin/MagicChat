import { act, renderHook } from "@testing-library/react"
import { useLayoutEffect } from "react"
import { expect, it, vi } from "vitest"
import { createClient } from "@sdk"
import { SdkContext } from "@/sdk/context"
import type { Session } from "@/sdk/runtime"
import { useConversationDrafts } from "./use-conversation-drafts"

it("读盘期间立即输入和清空，登出再卸载不回写旧草稿", async () => {
  const older = {
    text: "旧草稿",
    updatedAt: Date.now() - 1000,
    mentions: [],
    replyTarget: null,
  }
  const writes = vi.fn()
  const client = await createClient({
    serverId: "web",
    serverUrl: "https://example.test",
    userId: crypto.randomUUID(),
    host: async (_, receive) => ({
      post({ op, id, args }) {
        if (op === "drafts.saveVersion" || op === "drafts.clear")
          writes(op, args)
        const value =
          op === "drafts.snapshot"
            ? { body: older, revision: 1 }
            : { revision: 2 }
        queueMicrotask(() => receive({ t: "reply", id, value }))
      },
      close() {},
    }),
  })
  const session = {
    client: {
      drafts: {
        ...client.drafts,
        restore: async () => ({ one: older, two: older, three: older }),
      },
    },
  } as unknown as Session
  const { result, unmount } = renderHook(
    () => {
      const drafts = useConversationDrafts()
      const { connect } = drafts
      useLayoutEffect(() => connect("one"), [connect])
      return drafts
    },
    {
      wrapper: ({ children }) => (
        <SdkContext.Provider value={session}>{children}</SdkContext.Provider>
      ),
    }
  )
  await act(async () => {
    result.current.updateConversationDraft("one", (d) => ({
      ...d,
      text: "新草稿",
    }))
    result.current.clearConversationDraft("two")
  })
  expect(result.current.drafts.one.text).toBe("新草稿")
  expect(result.current.drafts.two).toBeUndefined()
  expect(result.current.drafts.three).toEqual(older)
  await act(async () => {
    await client.logout()
  })
  expect(writes).toHaveBeenCalledWith(
    "drafts.saveVersion",
    expect.objectContaining({
      conversationId: "one",
      body: result.current.drafts.one,
    })
  )
  expect(writes).toHaveBeenCalledWith("drafts.clear", { conversationId: "two" })
  unmount()
  expect(writes).toHaveBeenCalledTimes(2)
})
