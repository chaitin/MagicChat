import { renderHook } from "@testing-library/react"
import { it, expect, vi } from "vitest"
import { SdkContext } from "@/sdk/context"
import type { Session } from "@/sdk/runtime"
import { useConversationActions } from "./use-conversation-actions"

it.each([true, false])(
  "群公告只提交一次，补读成功=%s，不走旧接口或拉通讯录",
  async (available) => {
    const id = "group-1"
    const setAnnouncement = vi.fn().mockResolvedValue({ id, syncPending: true })
    const get = vi
      .fn()
      .mockResolvedValue(
        available ? { id, type: "group", name: "讨论组" } : null
      )
    const session = {
      client: { groups: { setAnnouncement }, conversations: { get } },
    } as unknown as Session
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(Error("意外的 HTTP 请求"))
    try {
      const { result } = renderHook(
        () =>
          useConversationActions({
            workspace: false,
            handleError: vi.fn(),
            navigate: vi.fn(),
            setConversationMessageStates: vi.fn(),
            setConversations: vi.fn(),
          }),
        {
          wrapper: ({ children }) => (
            <SdkContext.Provider value={session}>
              {children}
            </SdkContext.Provider>
          ),
        }
      )
      const request = result.current.updateGroupConversationAnnouncement(
        id,
        "新公告"
      )
      if (available) await expect(request).resolves.toMatchObject({ id })
      else await expect(request).rejects.toThrow("不要重复提交")
      expect(setAnnouncement).toHaveBeenCalledExactlyOnceWith(id, "新公告")
      expect(get).toHaveBeenCalledExactlyOnceWith(id, { refresh: true })
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      fetch.mockRestore()
    }
  }
)
