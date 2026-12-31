import { renderHook } from "@testing-library/react"
import { it, expect, vi } from "vitest"
import { SdkContext } from "@/sdk/context"
import type { Session } from "@/sdk/runtime"
import { useConversationActions } from "./use-conversation-actions"

it.each(["direct", "app"] as const)(
  "独立工作区打开 %s 会话时声明 UI 消息能力，无需打开聊天 SDK",
  async (type) => {
    const setConversations = vi.fn()
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) => {
        if (new Headers(init?.headers).get("X-MagicChat-UI-Version") !== "1") {
          return Response.json(
            { success: false, error: { code: "client_upgrade_required" } },
            { status: 426 }
          )
        }
        return Response.json({
          success: true,
          data: {
            conversation: {
              id: "conversation",
              type,
              name: "会话",
              created_at: "2026-01-01T00:00:00Z",
            },
          },
        })
      })
    try {
      const { result } = renderHook(() =>
        useConversationActions({
          workspace: true,
          handleError: (error) => {
            throw error
          },
          navigate: vi.fn(),
          setConversationMessageStates: vi.fn(),
          setConversations,
        })
      )
      const request =
        type === "direct"
          ? result.current.openDirectConversation("user-1")
          : result.current.openAppConversation("app-1")
      await expect(request).resolves.toMatchObject({ id: "conversation", type })
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        `/api/client/conversations/${type === "direct" ? "direct" : "apps"}`,
        expect.objectContaining({
          method: "POST",
          credentials: "include",
          body: JSON.stringify(
            type === "direct" ? { user_id: "user-1" } : { app_id: "app-1" }
          ),
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            "X-MagicChat-UI-Version": "1",
          }),
        })
      )
      expect(setConversations).toHaveBeenCalledOnce()
    } finally {
      fetch.mockRestore()
    }
  }
)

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
