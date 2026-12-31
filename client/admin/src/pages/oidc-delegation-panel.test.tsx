// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { OIDCDelegationPanel } from "./oidc-delegation-panel"
import {
  OIDCRequestError,
  type OIDCSettings,
  type OIDCServiceType,
} from "@/lib/admin-oidc"
const api = vi.hoisted(() => ({
  saveOIDCDelegation: vi.fn(),
  rotateDelegationSigningKey: vi.fn(),
  getOIDCSettings: vi.fn(),
}))
vi.mock("@/lib/admin-oidc", async (original) => ({
  ...(await original<typeof import("@/lib/admin-oidc")>()),
  ...api,
}))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})
function state(): OIDCSettings {
  const client = (
    id: string,
    name: string,
    service_type: OIDCServiceType = "general"
  ) => ({
    service_type,
    client_id: id,
    name,
    client_instance_id: id + "-instance",
    disabled: false,
    generation: 1,
    scopes: ["openid"],
    service_scopes: [],
    redirect_uris: ["https://" + id + ".test/callback"],
    post_logout_redirect_uris: [],
    backchannel_logout_uri: "",
    secret_configured: true,
  })
  return {
    version: 4,
    delegation_version: 2,
    enabled: true,
    issuer: "https://chat.example",
    discovery_url: "",
    jwks_url: "",
    signing_keys: { keys: [] },
    clients: [
      client("source", "助手服务"),
      client("magicdoc", "文档服务", "document"),
      client("magicmeet", "会议服务", "meeting"),
    ],
    delegation: {
      enabled: false,
      senders: [{ client_id: "source" }],
      resources: [
        {
          client_id: "magicdoc",
          audience: "magicdoc-api",
          enabled: false,
          scopes: ["magicdoc.documents.read"],
        },
      ],
      bindings: [],
      activation_generation: "generation",
      scope_catalog: [
        { scope: "magicdoc.documents.read", description: "读取文档" },
        { scope: "magicdoc.documents.create", description: "创建空白文档" },
        { scope: "magicdoc.permissions.write", description: "设置成员权限" },
        { scope: "magicmeet.meetings.read", description: "查询会议" },
        { scope: "magicmeet.meetings.create", description: "创建会议" },
      ],
    },
  }
}
function saveButton() {
  return screen.getByRole("button", { name: "保存委托配置" })
}
it("requires an explicit confirmation of the migrated access model", async () => {
  const s = state()
  s.delegation!.approval_required = true
  const saved = structuredClone(s)
  saved.delegation!.approval_required = false
  api.saveOIDCDelegation.mockResolvedValue(saved)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  expect(screen.getByRole("alert").textContent).toContain(
    "升级后的委托访问范围需要确认"
  )
  expect((saveButton() as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(saveButton())
  expect(screen.getByRole("dialog").textContent).toContain(
    "旧版定向和用户名单限制不再适用"
  )
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
  await confirmSave()
  expect(api.saveOIDCDelegation).toHaveBeenCalledWith(
    4,
    2,
    expect.objectContaining({ enabled: false }),
    [],
    true
  )
})
async function confirmSave() {
  fireEvent.click(saveButton())
  fireEvent.click(screen.getByRole("button", { name: "确认保存" }))
  await waitFor(() => expect(api.saveOIDCDelegation).toHaveBeenCalled())
}
it("uses service names and hides key, audience, directional policy and UUID details", () => {
  const s = state()
  s.delegation!.bindings = [
    {
      client_id: "source",
      client_instance_id: "internal-instance",
      mismatch: false,
    },
  ]
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  expect(screen.getByRole("button", { name: "移除来源 助手服务" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: /更换来源|更换目标/ })).toBeNull()
  for (const text of ["自动获取来源公钥", "定向批准策略", "internal-instance"])
    expect(screen.queryByText(text)).toBeNull()
  expect(screen.queryByLabelText("目标 Audience 1")).toBeNull()
  expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
})
it("searches permissions without losing selected items and saves only explicit choices", async () => {
  const s = state()
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.change(screen.getByRole("textbox", { name: "搜索业务权限" }), {
    target: { value: "创建" },
  })
  expect(
    screen.queryByRole("checkbox", { name: /magicdoc\.documents\.read/ })
  ).toBeNull()
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicdoc\.documents\.create/ })
  )
  fireEvent.change(screen.getByRole("textbox", { name: "搜索业务权限" }), {
    target: { value: "no-match" },
  })
  expect(screen.getByText("没有匹配的操作，试试其他关键词。")).toBeTruthy()
  await confirmSave()
  const payload = api.saveOIDCDelegation.mock.calls[0][2]
  expect(payload.resources[0]).toEqual({
    client_id: "magicdoc",
    enabled: false,
    scopes: ["magicdoc.documents.read", "magicdoc.documents.create"],
  })
  expect(payload).not.toHaveProperty("policies")
  expect(payload.resources[0]).not.toHaveProperty("audience")
})
it("bulk selection only applies to matching permissions in that group", async () => {
  const s = state()
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.change(screen.getByRole("textbox", { name: "搜索业务权限" }), {
    target: { value: "创建" },
  })
  fireEvent.click(screen.getByRole("button", { name: "选择文档组匹配权限" }))
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].resources[0].scopes).toEqual([
    "magicdoc.documents.read",
    "magicdoc.documents.create",
  ])
})
it("adds only the explicitly selected source after confirmation and can reset changes", async () => {
  render(<OIDCDelegationPanel settings={state()} onSaved={vi.fn()} />)
  const save = saveButton() as HTMLButtonElement
  fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
  expect(save.disabled).toBe(true)
  expect(
    (screen.getByRole("button", { name: "确认添加" }) as HTMLButtonElement)
      .disabled
  ).toBe(true)
  expect(screen.queryByRole("checkbox", { name: /助手服务/ })).toBeNull()
  fireEvent.click(screen.getByRole("checkbox", { name: /会议服务/ }))
  expect(screen.queryByRole("button", { name: "移除来源 会议服务" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "确认添加" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getByRole("button", { name: "移除来源 会议服务" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
  expect(screen.queryByRole("checkbox", { name: /会议服务/ })).toBeNull()
  fireEvent.click(screen.getByRole("checkbox", { name: /文档服务/ }))
  fireEvent.click(screen.getByRole("button", { name: "确认添加" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    (screen.getByRole("button", { name: "添加来源" }) as HTMLButtonElement)
      .disabled
  ).toBe(true)
  expect(screen.getByText("有未保存的更改")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "重置" }))
  expect(screen.queryByRole("button", { name: "移除来源 会议服务" })).toBeNull()
  expect(screen.queryByRole("button", { name: "移除来源 文档服务" })).toBeNull()
  expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
})

it.each(["cancel", "toggle", "escape"])(
  "dismisses the service picker with %s without changing the draft",
  async (action) => {
    render(<OIDCDelegationPanel settings={state()} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
    fireEvent.click(screen.getByRole("checkbox", { name: /文档服务/ }))
    if (action === "cancel")
      fireEvent.click(screen.getByRole("button", { name: "取消" }))
    else if (action === "toggle")
      fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
    else fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
    expect(
      screen.queryByRole("button", { name: "移除来源 文档服务" })
    ).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
    expect(
      (screen.getByRole("button", { name: "确认添加" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(screen.queryByRole("combobox")).toBeNull()
  }
)

it("shows a service name once when it is identical to the client ID", () => {
  const s = state()
  s.clients[0].name = "source"
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  const sources = screen.getByRole("region", { name: "来源服务" })
  expect(within(sources).getAllByText("source")).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "添加目标" }))
  expect(
    within(screen.getByRole("dialog")).getAllByText("source")
  ).toHaveLength(1)
})

it("adds a meeting target from an anchored picker after confirmation", async () => {
  const s = state()
  s.clients[0].disabled = true
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: "添加目标" }))
  const dialog = screen.getByRole("dialog", { name: "添加目标服务" })
  expect(
    screen.getByRole("region", { name: "目标服务" }).contains(dialog)
  ).toBe(false)
  expect(
    within(dialog).queryByRole("checkbox", { name: /文档服务/ })
  ).toBeNull()
  expect(
    within(dialog)
      .getByRole("checkbox", { name: /助手服务/ })
      .getAttribute("aria-disabled")
  ).toBe("true")
  fireEvent.change(within(dialog).getByRole("textbox", { name: "搜索服务" }), {
    target: { value: "magicmeet" },
  })
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /会议服务/ }))
  fireEvent.click(within(dialog).getByRole("button", { name: "确认添加" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    screen
      .getByRole("switch", { name: "启用目标 会议服务" })
      .getAttribute("aria-checked")
  ).toBe("false")
  expect(
    screen.getByRole("checkbox", { name: /magicmeet.meetings.create/ })
  ).toBeTruthy()
  expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
})
it("lists actual registrations without inventing clients from names or scope prefixes", () => {
  const s = state()
  s.clients = s.clients.filter((c) => c.client_id !== "magicmeet")
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: "添加目标" }))
  expect(screen.queryByText("会议服务（未接入）")).toBeNull()
  expect(screen.queryByRole("checkbox", { name: /会议服务/ })).toBeNull()
})

it("adds multiple sources together while preserving choices across searches", async () => {
  const s = state()
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: "添加来源" }))
  const dialog = screen.getByRole("dialog", { name: "添加来源服务" })
  const search = within(dialog).getByRole("textbox", { name: "搜索服务" })
  fireEvent.change(search, { target: { value: "文档" } })
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /文档服务/ }))
  fireEvent.change(search, { target: { value: "会议" } })
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /会议服务/ }))
  expect(within(dialog).getByText("已选 2 项")).toBeTruthy()
  fireEvent.change(search, { target: { value: "no-match" } })
  expect(within(dialog).getByText("没有匹配的服务")).toBeTruthy()
  expect(within(dialog).getByText("已选 2 项")).toBeTruthy()
  fireEvent.change(search, { target: { value: "" } })
  expect(
    within(dialog)
      .getByRole("checkbox", { name: /文档服务/ })
      .getAttribute("aria-checked")
  ).toBe("true")
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /文档服务/ }))
  expect(within(dialog).getByText("已选 1 项")).toBeTruthy()
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /文档服务/ }))
  fireEvent.click(within(dialog).getByRole("button", { name: "确认添加" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getAllByRole("button", { name: /^移除来源 / })).toHaveLength(3)
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].senders).toEqual([
    { client_id: "source" },
    { client_id: "magicmeet" },
    { client_id: "magicdoc" },
  ])
})

it("adds multiple targets without preselecting permissions or enabling either service", async () => {
  const s = state()
  s.delegation!.resources = []
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: "添加目标" }))
  const dialog = screen.getByRole("dialog", { name: "添加目标服务" })
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /文档服务/ }))
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /会议服务/ }))
  expect(within(dialog).getByText("已选 2 项")).toBeTruthy()
  fireEvent.click(within(dialog).getByRole("button", { name: "确认添加" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  for (const name of ["文档服务", "会议服务"]) {
    const toggle = screen.getByRole("switch", { name: `启用目标 ${name}` })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(toggle.getAttribute("aria-disabled")).toBe("true")
  }
  expect(screen.queryByRole("button", { name: /更换目标/ })).toBeNull()
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicdoc.documents.read/ })
  )
  const documentEditor = screen
    .getByRole("switch", { name: "启用目标 文档服务" })
    .closest("details")!
  expect(documentEditor.open).toBe(true)
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicdoc.documents.create/ })
  )
  fireEvent.click(screen.getByRole("switch", { name: "启用目标 文档服务" }))
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicmeet.meetings.read/ })
  )
  const meetingEditor = screen
    .getByRole("switch", { name: "启用目标 会议服务" })
    .closest("details")!
  expect(meetingEditor.open).toBe(true)
  fireEvent.click(documentEditor.querySelector("summary")!)
  expect(documentEditor.open).toBe(false)
  fireEvent.click(meetingEditor.querySelector("summary")!)
  expect(meetingEditor.open).toBe(false)
  fireEvent.click(documentEditor.querySelector("summary")!)
  expect(documentEditor.open).toBe(true)
  expect(meetingEditor.open).toBe(false)
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].resources).toEqual([
    {
      client_id: "magicdoc",
      enabled: true,
      scopes: ["magicdoc.documents.read", "magicdoc.documents.create"],
    },
    {
      client_id: "magicmeet",
      enabled: false,
      scopes: ["magicmeet.meetings.read"],
    },
  ])
})

it.each(["添加来源", "添加目标"])(
  "toggles %s without changing the draft",
  async (name) => {
    render(<OIDCDelegationPanel settings={state()} onSaved={vi.fn()} />)
    const button = screen.getByRole("button", { name })
    fireEvent.click(button)
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(button.getAttribute("aria-expanded")).toBe("true")
    fireEvent.click(button)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
  }
)
it("uses an explicit meeting type with a custom ID and a misleading display name", async () => {
  const s = state()
  s.clients[1] = {
    ...s.clients[1],
    client_id: "custom-conference",
    name: "文档服务",
    service_type: "meeting",
  }
  s.delegation!.resources[0].client_id = "custom-conference"
  s.delegation!.resources[0].scopes = ["magicmeet.meetings.read"]
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  expect(
    screen.queryByRole("checkbox", { name: /magicdoc.documents.read/ })
  ).toBeNull()
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicmeet.meetings.create/ })
  )
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].resources[0]).toEqual({
    client_id: "custom-conference",
    enabled: false,
    scopes: ["magicmeet.meetings.read", "magicmeet.meetings.create"],
  })
})
it("does not infer a document type from a reserved client ID", () => {
  const s = state()
  s.clients[1].service_type = "general"
  s.delegation!.resources[0].scopes = ["custom.read"]
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  expect(
    screen.queryByRole("checkbox", { name: /magicdoc.documents.read/ })
  ).toBeNull()
  expect(screen.getByRole("textbox", { name: "自定义业务权限" })).toBeTruthy()
})
it("uses a custom permission editor with explicit add/remove and no duplicate permissions", async () => {
  const s = state()
  s.delegation!.resources[0] = {
    client_id: "source",
    audience: "source-api",
    enabled: false,
    scopes: ["custom.read"],
  }
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.change(screen.getByRole("textbox", { name: "自定义业务权限" }), {
    target: { value: "custom.read custom.write" },
  })
  fireEvent.keyDown(screen.getByRole("textbox", { name: "自定义业务权限" }), {
    key: "Enter",
  })
  fireEvent.click(screen.getByRole("button", { name: "移除权限 custom.read" }))
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].resources[0].scopes).toEqual([
    "custom.write",
  ])
})
it("preserves the draft after save failure and retries with both versions", async () => {
  const s = state()
  api.saveOIDCDelegation
    .mockRejectedValueOnce(new Error("连接失败"))
    .mockResolvedValueOnce(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(
    screen.getByRole("checkbox", { name: /magicdoc\.documents\.create/ })
  )
  await confirmSave()
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "连接失败"
  )
  expect(
    screen
      .getByRole("checkbox", { name: /magicdoc\.documents\.create/ })
      .getAttribute("aria-checked")
  ).toBe("true")
  await confirmSave()
  await waitFor(() => expect(api.saveOIDCDelegation).toHaveBeenCalledTimes(2))
  expect(api.saveOIDCDelegation.mock.calls[1][0]).toBe(4)
  expect(api.saveOIDCDelegation.mock.calls[1][1]).toBe(2)
})
it("requires explicit instance reapproval and keeps key rotation separate", async () => {
  const s = state()
  s.delegation!.bindings = [
    { client_id: "source", client_instance_id: "old", mismatch: true },
  ]
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  expect(screen.getByText("服务登记已变更")).toBeTruthy()
  fireEvent.click(screen.getByRole("checkbox", { name: /助手服务 source/ }))
  fireEvent.click(screen.getByRole("button", { name: "重新批准并保存" }))
  const dialog = screen.getByRole("dialog")
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole("button", { name: "确认保存" }))
  await waitFor(() =>
    expect(api.saveOIDCDelegation).toHaveBeenCalledWith(
      4,
      2,
      expect.anything(),
      ["source"],
      false
    )
  )
  expect(api.rotateDelegationSigningKey).not.toHaveBeenCalled()
})

it("turns off a target when its last permission is removed", () => {
  const s = state()
  s.delegation!.resources[0].enabled = true
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  fireEvent.click(screen.getByRole("button", { name: "清空选择" }))
  const toggle = screen.getByRole("switch", { name: "启用目标 文档服务" })
  expect(toggle.getAttribute("aria-checked")).toBe("false")
  expect(toggle.getAttribute("aria-disabled")).toBe("true")
  expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
})

it("explains invalid custom permissions and lets the administrator correct them", async () => {
  const s = state()
  s.delegation!.resources[0] = {
    client_id: "source",
    audience: "source-api",
    enabled: false,
    scopes: ["custom.read"],
  }
  api.saveOIDCDelegation.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={vi.fn()} />)
  const input = screen.getByRole("textbox", { name: "自定义业务权限" })
  fireEvent.change(input, { target: { value: "custom.*" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(screen.getByRole("alert").textContent).toContain("不支持通配符")
  expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(input, { target: { value: "custom.write" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(screen.queryByRole("alert")).toBeNull()
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[0][2].resources[0].scopes).toEqual([
    "custom.read",
    "custom.write",
  ])
})

it("reloads both versions on conflict before accepting a new save", async () => {
  const latest = state()
  latest.version = 5
  latest.delegation_version = 3
  const onSaved = vi.fn()
  api.saveOIDCDelegation
    .mockRejectedValueOnce(new OIDCRequestError("版本冲突", 409))
    .mockResolvedValueOnce(latest)
  api.getOIDCSettings.mockResolvedValue(latest)
  const { rerender } = render(
    <OIDCDelegationPanel settings={state()} onSaved={onSaved} />
  )
  fireEvent.click(screen.getByRole("switch", { name: "启用用户委托" }))
  await confirmSave()
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(latest))
  expect(screen.queryByRole("dialog")).toBeNull()
  rerender(<OIDCDelegationPanel settings={latest} onSaved={onSaved} />)
  fireEvent.click(screen.getByRole("switch", { name: "启用用户委托" }))
  await confirmSave()
  expect(api.saveOIDCDelegation.mock.calls[1].slice(0, 2)).toEqual([5, 3])
})

it("allows rotation while migration approval is pending but still guards draft edits", async () => {
  const s = state()
  s.delegation!.approval_required = true
  const rotated = structuredClone(s)
  rotated.delegation_version = 3
  api.rotateDelegationSigningKey.mockResolvedValue(rotated)
  const onSaved = vi.fn()
  render(<OIDCDelegationPanel settings={s} onSaved={onSaved} />)
  fireEvent.click(screen.getByText("维护操作"))
  const rotate = screen.getByRole("button", {
    name: "轮换委托签名密钥",
  }) as HTMLButtonElement
  expect(rotate.disabled).toBe(false)
  fireEvent.click(screen.getByRole("switch", { name: "启用用户委托" }))
  expect(rotate.disabled).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "重置" }))
  expect(rotate.disabled).toBe(false)
  expect((saveButton() as HTMLButtonElement).disabled).toBe(false)
  expect(
    (screen.getByRole("button", { name: "重置" }) as HTMLButtonElement).disabled
  ).toBe(true)
  expect(screen.getByText("待确认升级后的访问范围")).toBeTruthy()
  fireEvent.click(rotate)
  fireEvent.click(screen.getByRole("button", { name: "确认轮换" }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(rotated))
  expect(api.rotateDelegationSigningKey).toHaveBeenCalledExactlyOnceWith(4, 2)
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
  expect(screen.getByRole("alert").textContent).toContain(
    "升级后的委托访问范围需要确认"
  )
})

it("keeps unsaved edits from being discarded by signing key rotation", async () => {
  const s = state()
  const onSaved = vi.fn()
  api.rotateDelegationSigningKey.mockResolvedValue(s)
  render(<OIDCDelegationPanel settings={s} onSaved={onSaved} />)
  fireEvent.click(screen.getByText("维护操作"))
  fireEvent.click(screen.getByRole("switch", { name: "启用用户委托" }))
  const rotate = screen.getByRole("button", {
    name: "轮换委托签名密钥",
  }) as HTMLButtonElement
  expect(rotate.disabled).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "重置" }))
  expect(rotate.disabled).toBe(false)
  fireEvent.click(rotate)
  const dialog = screen.getByRole("dialog")
  expect(
    within(dialog).getByText(
      "全部旧委托签名密钥及公钥将被移除，现有委托授权和令牌失效，需重新授权后继续使用。普通登录签名密钥不受影响。"
    )
  ).toBeTruthy()
  expect(api.rotateDelegationSigningKey).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "确认轮换" }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(s))
  expect(api.rotateDelegationSigningKey).toHaveBeenCalledWith(4, 2)
  expect(api.saveOIDCDelegation).not.toHaveBeenCalled()
})

it("closes a stale rotation confirmation and requires confirmation with the latest delegation version", async () => {
  const latest = state()
  latest.delegation_version = 3
  const onSaved = vi.fn()
  api.rotateDelegationSigningKey
    .mockRejectedValueOnce(new OIDCRequestError("版本冲突", 409))
    .mockResolvedValueOnce(latest)
  api.getOIDCSettings.mockResolvedValue(latest)
  const { rerender } = render(
    <OIDCDelegationPanel settings={state()} onSaved={onSaved} />
  )
  fireEvent.click(screen.getByText("维护操作"))
  fireEvent.click(screen.getByRole("button", { name: "轮换委托签名密钥" }))
  fireEvent.click(screen.getByRole("button", { name: "确认轮换" }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(latest))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(api.rotateDelegationSigningKey).toHaveBeenCalledExactlyOnceWith(4, 2)
  rerender(<OIDCDelegationPanel settings={latest} onSaved={onSaved} />)
  fireEvent.click(screen.getByRole("button", { name: "轮换委托签名密钥" }))
  fireEvent.click(screen.getByRole("button", { name: "确认轮换" }))
  await waitFor(() =>
    expect(api.rotateDelegationSigningKey).toHaveBeenLastCalledWith(4, 3)
  )
})
