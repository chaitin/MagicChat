import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MemoryRouter, Routes, Route } from "react-router"
import { DocumentsPage } from "./documents-page"
vi.mock("@/lib/integration-context", () => { const sdk = { documents: {
  open: async (target: { integrationId?: string; resourceId?: string }, options: { signal: AbortSignal }) => {
    const response = await fetch('/api/client/documents/workspace', { credentials: 'include', signal: options.signal })
    const value = await response.json()
    if (!response.ok || !value.success) throw new Error(value.error?.message ?? '加载文档服务失败')
    const { parseStandaloneDocuments, standaloneDocumentURL } = await import('../../../shared/standalone-documents')
    const workspace = parseStandaloneDocuments(value.data)
    return { workspace, url: standaloneDocumentURL(workspace, target) }
  }
} }; return { useIntegrations: () => sdk } })
vi.mock("@/components/client-document-title", () => ({
  ClientDocumentTitle: () => null,
}))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
it.each([
  ["https:", "http://10.10.4.141:18084", false],
  ["http:", "http://10.10.4.141:18084", true],
  ["https:", "https://docs.example", true],
])(
  "handles a %s host and %s document service",
  async (protocol, origin, embedded) => {
    vi.stubGlobal("window", { location: { protocol } })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              url: `${origin}/studio/`,
              origins: [origin],
              identity_origin: "https://chat.example",
            },
          })
        )
      )
    )
    render(
      <MemoryRouter>
        <DocumentsPage />
      </MemoryRouter>
    )
    if (embedded) {
      expect(await screen.findByTitle("文档工作台")).toHaveAttribute(
        "src",
        `${origin}/studio/`
      )
    } else {
      const link = await screen.findByRole("link", { name: "打开文档工作台" })
      expect(link).toHaveAttribute("href", `${origin}/studio/`)
      expect(link).toHaveAttribute("target", "_blank")
      expect(link).toHaveAttribute("rel", "noopener noreferrer")
      expect(screen.queryByTitle("文档工作台")).toBeNull()
      expect(screen.getByRole("link", { name: "返回聊天" })).toHaveAttribute(
        "href",
        "/chat"
      )
    }
  }
)
it("embeds the module list without replacing the current tab or opening another window", async () => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        success: true,
        data: {
          url: "https://docs.example/studio/",
          origins: ["https://docs.example"],
          identity_origin: "https://chat.example",
        },
      })
    )
  )
  vi.stubGlobal("fetch", fetcher)
  render(
    <MemoryRouter>
      <DocumentsPage />
    </MemoryRouter>
  )
  const frame = await screen.findByTitle("文档工作台")
  expect(screen.queryByRole("link", { name: "独立窗口打开" })).toBeNull()
  expect(frame).toHaveAttribute("src", "https://docs.example/studio/")
  expect(frame).toHaveAttribute(
    "sandbox",
    expect.stringContaining("allow-popups-to-escape-sandbox")
  )
  expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation")
  expect(frame.getAttribute("sandbox")).not.toContain(
    "allow-storage-access-by-user-activation"
  )
  expect(screen.queryByRole("link", { name: "打开文档工作台" })).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledWith(
    "/api/client/documents/workspace",
    expect.objectContaining({ credentials: "include" })
  )
  expect(screen.queryByRole("combobox")).toBeNull()
})

it.each([true, false, "true", undefined])(
  "only allows Storage Access when the server explicitly enables test mode (%s)",
  async (enabled) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              url: "https://docs.example/studio/",
              origins: ["https://docs.example"],
              identity_origin: "https://chat.example",
              test_cross_site_login: enabled,
            },
          })
        )
      )
    )
    render(
      <MemoryRouter>
        <DocumentsPage />
      </MemoryRouter>
    )
    const frame = await screen.findByTitle("文档工作台")
    expect(
      frame
        .getAttribute("sandbox")
        ?.includes("allow-storage-access-by-user-activation")
    ).toBe(enabled === true)
    expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation")
  }
)
it("shows a retry when the module is unconfigured", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          error: { message: "文档服务未配置" },
        }),
        { status: 503 }
      )
    )
  )
  render(
    <MemoryRouter>
      <DocumentsPage />
    </MemoryRouter>
  )
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("文档服务未配置")
  )
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument()
})

it.each(["magicdoc", "disabled"])(
  "opens only a registered integration resource (%s)",
  async (integrationId) => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              url: "https://docs.example/studio/",
              origins: ["https://docs.example"],
              identity_origin: "https://chat.example",
              integrations: ["magicdoc"],
            },
          })
        )
      )
    )
    render(
      <MemoryRouter
        initialEntries={[`/documents/external/${integrationId}/d1`]}
      >
        <Routes>
          <Route
            path="/documents/external/:integrationId/:resourceId"
            element={<DocumentsPage />}
          />
        </Routes>
      </MemoryRouter>
    )
    if (integrationId === "magicdoc") {
      expect(
        await screen.findByRole("link", { name: "打开文档工作台" })
      ).toHaveAttribute("href", "https://docs.example/studio/docs/d1")
      expect(open).not.toHaveBeenCalled()
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "未配置或已停用"
      )
      expect(open).not.toHaveBeenCalled()
    }
    open.mockRestore()
  }
)
