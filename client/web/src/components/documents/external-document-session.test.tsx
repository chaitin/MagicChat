import { act, render, screen, waitFor } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router"
import { useState, type ReactNode } from "react"
import { beforeEach, expect, it, vi } from "vitest"
import { ExternalDocumentSession } from "./external-document-session"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("@/lib/magicdoc-api", () => ({ magicDocRequest: mocks.request }))
const props = { documentId: "doc-a" }
function MemoryRouter({ children }: { children: ReactNode }) {
  const [router] = useState(() =>
    createMemoryRouter([{ path: "*", element: children }])
  )
  return <RouterProvider router={router} />
}
beforeEach(() => {
  mocks.request.mockReset().mockResolvedValue({
    document_id: "doc-a",
    url: "https://docs.example/studio/?md=remote-id",
    remote_key: "md:remote-id",
    remote_auth: false,
  })
})
it("embeds the external workspace without an application header", async () => {
  render(
    <MemoryRouter>
      <ExternalDocumentSession {...props} />
    </MemoryRouter>
  )
  const frame = await screen.findByTitle("MagicDoc 文档编辑器")
  expect(frame).toHaveAttribute(
    "src",
    "https://docs.example/studio/?md=remote-id"
  )
  expect(mocks.request).toHaveBeenCalledWith(
    "doc-a",
    "external-session",
    expect.any(AbortSignal),
    {}
  )
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
  expect(screen.queryByRole("button")).not.toBeInTheDocument()
})
it("surfaces provider failures without creating an editor", async () => {
  mocks.request.mockRejectedValueOnce(new Error("无法连接独立 MagicDoc 服务"))
  render(
    <MemoryRouter>
      <ExternalDocumentSession {...props} />
    </MemoryRouter>
  )
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "无法连接独立 MagicDoc 服务"
  )
  expect(screen.queryByTitle("MagicDoc 文档编辑器")).not.toBeInTheDocument()
})
it("rejects unexpected executable workspace URLs", async () => {
  mocks.request.mockResolvedValueOnce({ url: "javascript:alert(1)" })
  render(
    <MemoryRouter>
      <ExternalDocumentSession {...props} />
    </MemoryRouter>
  )
  expect(await screen.findByRole("alert")).toHaveTextContent("文档服务地址无效")
})

it("protects native mobile removal while an external editor is mounted and clears it on cleanup", async () => {
  const postMessage = vi.fn()
  const host = window as Window & {
    ReactNativeWebView?: { postMessage(value: string): void }
  }
  host.ReactNativeWebView = { postMessage }
  try {
    const view = render(
      <MemoryRouter>
        <ExternalDocumentSession {...props} />
      </MemoryRouter>
    )
    await screen.findByTitle("MagicDoc 文档编辑器")
    await waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        JSON.stringify({
          type: "document-download-context",
          documentId: "doc-a",
          pageUrl: window.location.href,
          documentType: "markdown",
        })
      )
      expect(postMessage).toHaveBeenLastCalledWith(
        JSON.stringify({ type: "document-dirty", dirty: true })
      )
    })
    view.unmount()
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({
        type: "document-download-context",
        documentId: "doc-a",
        pageUrl: window.location.href,
        documentType: null,
      })
    )
    expect(postMessage).toHaveBeenLastCalledWith(
      JSON.stringify({ type: "document-dirty", dirty: false })
    )
  } finally {
    delete host.ReactNativeWebView
  }
})

it.each(["Back", "Forward"])(
  "confirms browser %s before removing the editor and preserves it on cancellation",
  async (direction) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false)
    const editor = "/documents/doc-a"
    const directory = "/documents"
    const router = createMemoryRouter(
      [
        { path: directory, element: <p>文档目录</p> },
        { path: editor, element: <ExternalDocumentSession {...props} /> },
      ],
      {
        initialEntries:
          direction === "Back" ? [directory, editor] : [editor, directory],
        initialIndex: direction === "Back" ? 1 : 0,
      }
    )
    try {
      render(<RouterProvider router={router} />)
      const frame = await screen.findByTitle("MagicDoc 文档编辑器")
      const delta = direction === "Back" ? -1 : 1
      await act(() => router.navigate(delta))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
      expect(router.state.location.pathname).toBe(editor)
      expect(screen.getByTitle("MagicDoc 文档编辑器")).toBe(frame)
      expect(mocks.request).toHaveBeenCalledTimes(1)
      confirm.mockReturnValue(true)
      await act(() => router.navigate(delta))
      expect(await screen.findByText("文档目录")).toBeInTheDocument()
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(screen.queryByTitle("MagicDoc 文档编辑器")).not.toBeInTheDocument()
      await act(() => router.navigate(-delta))
      await screen.findByTitle("MagicDoc 文档编辑器")
      expect(confirm).toHaveBeenCalledTimes(2)
    } finally {
      confirm.mockRestore()
    }
  }
)

it.each(["document", "markdown"] as const)("relays generated %s bytes only from the active provider frame", async (documentType) => {
  const postMessage = vi.fn()
  const host = window as Window & {
    ReactNativeWebView?: { postMessage(value: string): void }
  }
  host.ReactNativeWebView = { postMessage }
  mocks.request.mockResolvedValueOnce({
    document_id: "doc-a",
    url: documentType === "markdown" ? "https://docs.example/studio/?md=remote-id" : "https://docs.example/studio/?doc=remote-id",
    remote_key: documentType === "markdown" ? "md:remote-id" : "rich:remote-id",
    remote_auth: false,
  })
  try {
    const view = render(
      <MemoryRouter>
        <ExternalDocumentSession {...props} />
      </MemoryRouter>
    )
    const frame = (await screen.findByTitle(
      "MagicDoc 文档编辑器"
    )) as HTMLIFrameElement
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        JSON.stringify({
          type: "document-download-context",
          documentId: "doc-a",
          pageUrl: window.location.href,
          documentType,
        })
      )
    )
    postMessage.mockClear()
    const data = {
      type: "magicchat-file-export",
      id: "word-1",
      phase: "chunk",
      index: 0,
      base64: "UEsDBAAAAAA=",
    }
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://attacker.example",
          source: frame.contentWindow,
          data,
        })
      )
    )
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://docs.example",
          source: window,
          data,
        })
      )
    )
    expect(postMessage).not.toHaveBeenCalled()
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "https://docs.example",
          source: frame.contentWindow,
          data,
        })
      )
    )
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({
        ...data,
        type: "document-file-export",
        documentId: "doc-a",
        documentType,
        pageUrl: window.location.href,
      })
    )
    const acknowledge = vi.spyOn(frame.contentWindow!, "postMessage")
    act(() =>
      window.dispatchEvent(
        new CustomEvent("magicchat-native-file-export-ack", {
          detail: {
            documentId: "another-document",
            id: "word-1",
            index: 0,
            ok: true,
          },
        })
      )
    )
    expect(acknowledge).not.toHaveBeenCalled()
    act(() =>
      window.dispatchEvent(
        new CustomEvent("magicchat-native-file-export-ack", {
          detail: { documentId: "doc-a", id: "word-1", index: 0, ok: true },
        })
      )
    )
    expect(acknowledge).toHaveBeenCalledWith(
      { type: "magicchat-file-export-ack", id: "word-1", index: 0, ok: true },
      "https://docs.example"
    )
    view.unmount()
    acknowledge.mockClear()
    act(() =>
      window.dispatchEvent(
        new CustomEvent("magicchat-native-file-export-ack", {
          detail: { documentId: "doc-a", id: "word-1", index: 0, ok: true },
        })
      )
    )
    expect(acknowledge).not.toHaveBeenCalled()
    acknowledge.mockRestore()
  } finally {
    delete host.ReactNativeWebView
  }
})
