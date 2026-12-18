import { renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import {
  writeConversationDrafts,
  readConversationDrafts,
} from "@/lib/conversation-drafts"
import { SdkContext } from "@/sdk/context"
import type { Session } from "@/sdk/runtime"
import { useConversationDrafts } from "./use-conversation-drafts"

it("迁移较新的旧版草稿，保留较新的 SDK 内容，清空项不会复活", async () => {
  const older = {
    text: "旧草稿",
    updatedAt: Date.now() - 1000,
    mentions: [],
    replyTarget: null,
  }
  const newer = { ...older, text: "新草稿", updatedAt: Date.now() }
  writeConversationDrafts("alice", { one: newer, two: older })
  localStorage.setItem("magicchat:draft-clear:alice:three", "1")
  const save = vi.fn(async () => {})
  const clear = vi.fn(async () => {})
  const session = {
    client: {
      drafts: {
        list: async () => ({ one: older, two: newer, three: older }),
        save,
        clear,
      },
    },
  } as unknown as Session
  const { result } = renderHook(() => useConversationDrafts("alice"), {
    wrapper: ({ children }) => (
      <SdkContext.Provider value={session}>{children}</SdkContext.Provider>
    ),
  })
  await waitFor(() =>
    expect(result.current.drafts).toEqual({ one: newer, two: newer })
  )
  expect(save).toHaveBeenCalledExactlyOnceWith("one", newer)
  expect(clear).toHaveBeenCalledExactlyOnceWith("three")
  expect(readConversationDrafts("alice")).toEqual({})
  expect(localStorage.getItem("magicchat:draft-clear:alice:three")).toBeNull()
})
