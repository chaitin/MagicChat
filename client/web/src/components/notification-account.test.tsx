import { render } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { expect, it, vi } from "vitest"
import {
  ClientDataContext,
  type ClientDataContextValue,
} from "@/lib/client-data-context"
import { SdkContext } from "@/sdk/context"
import type { Session } from "@/sdk/runtime"
import { ClientMessageNotificationSync } from "./client-message-notification-sync"

const show = vi.hoisted(() =>
  vi.fn<(options: { onClick: () => void }) => boolean>(() => true)
)
vi.mock("@/lib/browser-notifications", () => ({
  getBrowserNotificationPermission: () => "granted",
  showBrowserMessageNotification: show,
}))
vi.mock("@/lib/realtime-context", () => ({ useRealtime: () => ({}) }))
vi.mock("@/lib/message-notification-preferences", () => ({
  isBrowserMessageNotificationEnabled: () => true,
}))
vi.mock("@/lib/message-notification-sound", () => ({
  prepareMessageNotificationSound: vi.fn(),
  playMessageNotificationSound: vi.fn(),
}))

it("切换账号或退出后点击旧通知不再激活窗口", () => {
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {})
  const subscribe = vi.fn<(handler: (event: object) => void) => () => void>(() => vi.fn())
  function view(id: string) {
    const sdk = {
      identity: { user: { id } },
      client: { notifications: { subscribe } },
    } as unknown as Session
    const data = {
      me: { id },
      contactApps: [],
    } as unknown as ClientDataContextValue
    return (
      <MemoryRouter>
        <SdkContext.Provider value={sdk}>
          <ClientDataContext.Provider value={data}>
            <ClientMessageNotificationSync />
          </ClientDataContext.Provider>
        </SdkContext.Provider>
      </MemoryRouter>
    )
  }
  function receive(userId: string) {
    subscribe.mock.calls.at(-1)![0]({
      userId,
      summary: "测试",
      conversationId: "chat",
      messageId: "msg",
    })
    return show.mock.calls.at(-1)![0].onClick
  }
  const page = render(view("a"))
  const first = receive("a")
  page.rerender(view("b"))
  first()
  const second = receive("b")
  page.unmount()
  second()
  expect(focus).not.toHaveBeenCalled()
  focus.mockRestore()
})
