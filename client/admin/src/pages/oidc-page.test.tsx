// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import OIDCPage from "./oidc-page"
import { OIDCRequestError, type OIDCSettings } from "@/lib/admin-oidc"

const api = vi.hoisted(() => ({
  getOIDCSettings: vi.fn(),
  setOIDCEnabled: vi.fn(),
  deleteOIDCClient: vi.fn(),
  saveOIDCClient: vi.fn(),
  rotateOIDCSigningKey: vi.fn(),
  resetOIDCClientSecret: vi.fn(),
}))
vi.mock("@/lib/admin-oidc", async (original) => ({
  ...(await original<typeof import("@/lib/admin-oidc")>()),
  ...api,
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function state(version: number): OIDCSettings {
  return {
    version,
    enabled: true,
    issuer: "https://chat.example",
    discovery_url: "https://chat.example/.well-known/openid-configuration",
    jwks_url: "https://chat.example/oidc/jwks",
    signing_keys: { keys: [{ kid: "op-key" }] },
    clients: [
      {
        client_id: "docs",
        name: "MagicDoc",
        disabled: false,
        generation: 1,
        redirect_uris: ["https://docs.example/callback"],
        post_logout_redirect_uris: [],
        backchannel_logout_uri: "",
        scopes: ["openid", "profile"],
        service_scopes: ["identity.sessions.check"],
        secret_configured: true,
      },
    ],
  }
}
afterEach(cleanup)
beforeEach(() => {
  vi.resetAllMocks()
})

it("saves the chosen service type independently of the client name and ID", async () => {
  api.getOIDCSettings.mockResolvedValue(state(1))
  api.saveOIDCClient.mockResolvedValue(state(2))
  render(<OIDCPage />)
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
  fireEvent.change(screen.getByLabelText("服务类型"), {
    target: { value: "meeting" },
  })
  expect(
    screen.getByText(
      "修改类型会移除该客户端的目标委托配置，需要重新添加目标并选择权限。"
    )
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() =>
    expect(api.saveOIDCClient).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        client_id: "docs",
        name: "MagicDoc",
        service_type: "meeting",
      }),
      false
    )
  )
})

it("edits notification scopes without an application binding", async () => {
  api.getOIDCSettings.mockResolvedValue(state(1))
  api.saveOIDCClient.mockResolvedValue(state(2))
  render(<OIDCPage />)
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
  expect(screen.queryByLabelText("通知应用 ID（可选）")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() =>
    expect(api.saveOIDCClient).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ client_id: "docs" }),
      false
    )
  )
  expect(api.saveOIDCClient.mock.calls[0][1]).not.toHaveProperty(
    "notification_app_id"
  )
})

const scenarios = [
  {
    name: "disable provider",
    open: async () => {
      fireEvent.click(await screen.findByRole("switch"))
    },
    action: api.setOIDCEnabled,
    args: (version: number) => [version, false],
  },
  {
    name: "delete client",
    open: async () => {
      fireEvent.click(await screen.findByRole("button", { name: "删除" }))
    },
    action: api.deleteOIDCClient,
    args: (version: number) => [version, "docs"],
  },
  {
    name: "disable client",
    open: async () => {
      fireEvent.click(await screen.findByRole("button", { name: "停用" }))
    },
    action: api.saveOIDCClient,
    args: (version: number) => [
      version,
      { ...state(version).clients[0], disabled: true },
      false,
    ],
  },
  {
    name: "rotate signing key",
    open: async () => {
      fireEvent.click(await screen.findByRole("button", { name: "轮换密钥" }))
    },
    action: api.rotateOIDCSigningKey,
    args: (version: number) => [version],
  },
]
describe("OIDC configuration conflicts", () => {
  it.each(scenarios)(
    "clears a stale confirmation and uses the refreshed version: $name",
    async ({ open, action, args }) => {
      api.getOIDCSettings
        .mockResolvedValueOnce(state(1))
        .mockResolvedValueOnce(state(2))
      action
        .mockRejectedValueOnce(new OIDCRequestError("配置已更新，请刷新", 409))
        .mockResolvedValueOnce(state(3))
      render(<OIDCPage />)
      await open()
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "确认",
        })
      )
      await waitFor(() => expect(api.getOIDCSettings).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      expect(action).toHaveBeenNthCalledWith(1, ...args(1))
      await open()
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "确认",
        })
      )
      await waitFor(() => expect(action).toHaveBeenNthCalledWith(2, ...args(2)))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    }
  )

  it("clears stale confirmation even if reloading fails", async () => {
    api.getOIDCSettings
      .mockResolvedValueOnce(state(1))
      .mockRejectedValueOnce(new Error("network unavailable"))
    api.deleteOIDCClient.mockRejectedValueOnce(
      new OIDCRequestError("配置已更新", 409)
    )
    render(<OIDCPage />)
    fireEvent.click(await screen.findByRole("button", { name: "删除" }))
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确认",
      })
    )
    await waitFor(() => expect(api.getOIDCSettings).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(api.deleteOIDCClient).toHaveBeenCalledTimes(1)
  })

  it("retains the editable form and retries with the refreshed version", async () => {
    api.getOIDCSettings
      .mockResolvedValueOnce(state(1))
      .mockResolvedValueOnce(state(2))
    api.saveOIDCClient
      .mockRejectedValueOnce(new OIDCRequestError("配置已更新", 409))
      .mockResolvedValueOnce(state(3))
    render(<OIDCPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    fireEvent.change(dialog.getByLabelText("名称"), {
      target: { value: "Edited MagicDoc" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(api.getOIDCSettings).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(
        dialog.getByRole("button", { name: "保存" }).hasAttribute("disabled")
      ).toBe(false)
    )
    expect((dialog.getByLabelText("名称") as HTMLInputElement).value).toBe(
      "Edited MagicDoc"
    )
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(api.saveOIDCClient).toHaveBeenNthCalledWith(
        2,
        2,
        expect.objectContaining({ name: "Edited MagicDoc" }),
        false
      )
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})

describe("OIDC client secrets", () => {
  it("creates a client without JWKS and displays the generated secret once", async () => {
    api.getOIDCSettings.mockResolvedValue(state(1))
    api.saveOIDCClient.mockResolvedValue({
      ...state(2),
      client_id: "new-docs",
      client_secret: "generated-secret",
    })
    render(<OIDCPage />)
    fireEvent.click(await screen.findByRole("button", { name: /添加客户端/ }))
    const editor = within(await screen.findByRole("dialog"))
    expect(editor.queryByLabelText("客户端公钥（JWKS）")).toBeNull()
    expect(editor.queryByLabelText("集成 ID")).toBeNull()
    for (const [label, value] of [
      ["名称", "New Docs"],
      ["Client ID", "new-docs"],
      ["登录回调地址", "http://10.10.4.141:18084/studio/auth/callback"],
      ["退出后回调地址（可选）", "http://10.10.4.141:18084/studio/login"],
      ["退出通知地址（可选）", "http://10.10.4.141:18084/auth/logout-notice"],
    ]) {
      fireEvent.change(editor.getByLabelText(label), { target: { value } })
    }
    fireEvent.click(editor.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(api.saveOIDCClient).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          client_id: "new-docs",
          redirect_uris: ["http://10.10.4.141:18084/studio/auth/callback"],
          post_logout_redirect_uris: ["http://10.10.4.141:18084/studio/login"],
          backchannel_logout_uri: "http://10.10.4.141:18084/auth/logout-notice",
        }),
        true
      )
    )
    expect(api.saveOIDCClient.mock.calls[0][1]).not.toHaveProperty(
      "integration_id"
    )
    await screen.findByRole("heading", { name: "保存 Client Secret" })
    expect(
      (screen.getByLabelText("Client Secret") as HTMLInputElement).value
    ).toBe("generated-secret")
    fireEvent.click(screen.getByRole("button", { name: "已保存" }))
    await waitFor(() =>
      expect(screen.queryByLabelText("Client Secret")).toBeNull()
    )
    fireEvent.click(screen.getByRole("button", { name: "编辑" }))
    expect(screen.queryByDisplayValue("generated-secret")).toBeNull()
  })

  it("resets the secret after confirmation and uses a fresh version after conflicts", async () => {
    api.getOIDCSettings
      .mockResolvedValueOnce(state(1))
      .mockResolvedValueOnce(state(2))
    api.resetOIDCClientSecret
      .mockRejectedValueOnce(new OIDCRequestError("配置已更新", 409))
      .mockResolvedValueOnce({
        ...state(3),
        client_id: "docs",
        client_secret: "replacement-secret",
      })
    render(<OIDCPage />)
    for (const version of [1, 2]) {
      fireEvent.click(
        await screen.findByRole("button", { name: "重置 Secret" })
      )
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "确认",
        })
      )
      await waitFor(() =>
        expect(api.resetOIDCClientSecret).toHaveBeenCalledWith(version, "docs")
      )
      if (version === 1)
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    }
    await screen.findByRole("heading", { name: "保存 Client Secret" })
    expect(
      (screen.getByLabelText("Client Secret") as HTMLInputElement).value
    ).toBe("replacement-secret")
  })
})
