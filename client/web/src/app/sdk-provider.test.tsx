import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { expect, it, vi } from "vitest"
import type { ClientState } from "@sdk"
import { AppInfoContext } from "@/lib/app-info-context"
import { defaultAppInfo } from "@/lib/app-info"
import { SdkProvider } from "./sdk-provider"

const open = vi.hoisted(() => vi.fn())
vi.mock("@/sdk/runtime", () => ({ openSession: open }))

async function setup() {
  let snapshot: ClientState = {
    lifecycle: "active",
    online: true,
    connection: "disconnected",
    lastFullSync: null,
  }
  const listeners = new Set<(state: ClientState) => void>()
  const state = {
    current: () => snapshot,
    subscribe(fn: (state: ClientState) => void) {
      listeners.add(fn)
      fn(snapshot)
      return () => listeners.delete(fn)
    },
  }
  const change = (next: Partial<ClientState>) =>
    act(() => {
      snapshot = { ...snapshot, ...next }
      listeners.forEach((fn) => fn(snapshot))
    })
  const close = vi.fn(),
    setAuthenticated = vi.fn()
  const client = {
    state,
    device: { setForeground: async () => {} },
    setOnline: vi.fn(async () => {}),
  }
  open.mockReturnValue({
    opened: Promise.resolve({ client, identity: {} }),
    close,
  })
  const view = render(
    <MemoryRouter>
      <AppInfoContext.Provider value={{ ...defaultAppInfo, setAuthenticated }}>
        <SdkProvider>合成工作区</SdkProvider>
      </AppInfoContext.Provider>
    </MemoryRouter>
  )
  await screen.findByText("合成工作区")
  // 工作区可能先于 useSyncExternalStore 的订阅渲染出来，等监听就绪后再模拟状态变化。
  await waitFor(() => expect(listeners.size).toBe(1))
  return { change, close, view, listeners, setAuthenticated, client }
}

it("挂载即读取当前状态，断线与离线分开显示，失效撤下页面并取消订阅", async () => {
  const { change, setAuthenticated, view, listeners, close } = await setup()
  expect(screen.getByText("正在重新连接")).toBeInTheDocument()
  change({ online: false, connection: "offline" })
  expect(screen.getByText(/已离线/)).toBeInTheDocument()
  change({ lifecycle: "expired" })
  await waitFor(() => expect(setAuthenticated).toHaveBeenCalledWith(false))
  expect(screen.queryByText("合成工作区")).toBeNull()
  view.unmount()
  expect(listeners.size).toBe(0)
  expect(close).toHaveBeenCalledTimes(1)
})

it.each(["closing", "closed", "failed"] as const)(
  "%s 撤下工作区，不重复注销，仅故障显示重试",
  async (lifecycle) => {
    const { change, setAuthenticated, view, close } = await setup()
    change({ lifecycle, online: false, connection: "offline" })
    expect(screen.queryByText("合成工作区")).toBeNull()
    expect(!!screen.queryByRole("button", { name: "重试" })).toBe(
      lifecycle === "failed"
    )
    expect(setAuthenticated).not.toHaveBeenCalled()
    view.unmount()
    expect(close).toHaveBeenCalledTimes(1)
  }
)

it("历史隔离失败时撤下未托管的 Web 实例，不伪装成认证过期", async () => {
  const { view, setAuthenticated, close } = await setup()
  act(() => open.mock.calls.at(-1)![1]())
  expect(screen.queryByText("合成工作区")).toBeNull()
  expect(screen.getByRole("alert")).toHaveTextContent("历史")
  expect(setAuthenticated).not.toHaveBeenCalled()
  view.unmount()
  expect(close).toHaveBeenCalledTimes(1)
})

it("恢复联网回执在途时再次离线，仍通知 SDK 最后一次开关", async () => {
  const { change, client, view } = await setup()
  change({ online: false, connection: "offline" })
  const network = vi.spyOn(navigator, "onLine", "get")
  try {
    network.mockReturnValue(true)
    window.dispatchEvent(new Event("online"))
    network.mockReturnValue(false)
    window.dispatchEvent(new Event("offline"))
    expect(client.setOnline.mock.calls).toEqual([[true], [false]])
  } finally {
    network.mockRestore()
    view.unmount()
  }
})
