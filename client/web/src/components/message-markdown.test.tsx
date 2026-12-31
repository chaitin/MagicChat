import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { MessageMarkdown } from "@/components/message-markdown"
import { WorkspaceContext } from "@/lib/workspace-context"
import * as documentImages from "@/lib/document-image-api"
const acquire = vi.hoisted(() => vi.fn())
vi.mock("@/sdk/context", () => {
  const client = { attachments: { acquire } }
  return { useSdk: () => ({ client }) }
})
function lease(localUri: string) {
  return { localUri, release: vi.fn() }
}

describe("MessageMarkdown", () => {
  beforeEach(() => {
    acquire.mockReset()
  })

  it("独立任务窗口使用业务图片接口，不占用聊天附件租约", async () => {
    const resolve = vi
      .spyOn(documentImages, "resolveDocumentImageURLs")
      .mockResolvedValue({
        missingFileIds: [],
        urls: [
          {
            fileId: "task-1",
            url: "https://example.com/task.png",
            expiresAt: "2030-01-01T00:00:00Z",
          },
        ],
      })
    try {
      render(
        <WorkspaceContext.Provider value={true}>
          <MessageMarkdown content="![任务](attachment:task-1)" />
        </WorkspaceContext.Provider>
      )
      expect(await screen.findByRole("img", { name: "任务" })).toHaveAttribute(
        "src",
        "https://example.com/task.png"
      )
      expect(acquire).not.toHaveBeenCalled()
    } finally {
      resolve.mockRestore()
    }
  })

  it("任务图片读取及过期重试通过 UI 版本检查", async () => {
    const fileId = "550e8400-e29b-41d4-a716-446655440021"
    let reads = 0
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe("/api/client/temporary-files/read-urls")
        expect(JSON.parse(init?.body as string)).toEqual({ file_ids: [fileId] })
        if (new Headers(init?.headers).get("X-MagicChat-UI-Version") !== "1") {
          return Response.json(
            { success: false, error: { code: "client_upgrade_required" } },
            { status: 426 }
          )
        }
        reads++
        return Response.json({
          success: true,
          data: {
            urls: [
              {
                file_id: fileId,
                url: `https://example.com/task-${reads}.png`,
                expires_at: "2099-01-01T00:00:00Z",
                size_bytes: 4,
              },
            ],
          },
        })
      })
    try {
      render(
        <WorkspaceContext.Provider value={true}>
          <MessageMarkdown content={`![任务附件](attachment:${fileId})`} />
        </WorkspaceContext.Provider>
      )
      const image = await screen.findByRole("img", { name: "任务附件" })
      expect(image).toHaveAttribute("src", "https://example.com/task-1.png")
      fireEvent.error(image)
      fireEvent.click(await screen.findByRole("button", { name: "重试" }))
      expect(
        await screen.findByRole("img", { name: "任务附件" })
      ).toHaveAttribute("src", "https://example.com/task-2.png")
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(acquire).not.toHaveBeenCalled()
    } finally {
      fetch.mockRestore()
    }
  })

  it("resolves Desktop attachment references by file ID instead of persisting signed URLs", async () => {
    acquire.mockResolvedValue(lease("blob:cached-image"))
    render(<MessageMarkdown content="![截图](attachment:file-1)" />)
    expect(await screen.findByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "blob:cached-image"
    )
    expect(acquire).toHaveBeenCalledWith("file-1")
  })

  it("refreshes the read URL on retry without modifying the Markdown reference", async () => {
    acquire
      .mockRejectedValueOnce(new Error("图片已过期"))
      .mockResolvedValueOnce(lease("https://example.com/refreshed"))
    render(<MessageMarkdown content="![截图](attachment:file-1)" />)
    fireEvent.click(await screen.findByRole("button", { name: "重试" }))
    expect(await screen.findByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "https://example.com/refreshed"
    )
    expect(acquire).toHaveBeenCalledTimes(2)
  })

  it("clears the image error while a retry is pending", async () => {
    let resolveRetry!: (result: ReturnType<typeof lease>) => void
    acquire.mockRejectedValueOnce(new Error("图片已过期")).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRetry = resolve
      })
    )
    render(<MessageMarkdown content="![截图](attachment:file-1)" />)
    fireEvent.click(await screen.findByRole("button", { name: "重试" }))

    expect(screen.getByText("图片加载中…")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull()
    await act(async () => {
      resolveRetry(lease("https://example.com/refreshed"))
    })
    expect(screen.getByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "https://example.com/refreshed"
    )
  })

  it("resets retry state when switching to another attachment", async () => {
    acquire
      .mockRejectedValueOnce(new Error("图片已过期"))
      .mockRejectedValueOnce(new Error("仍然无法加载"))
      .mockResolvedValueOnce(lease("https://example.com/second"))
    const { rerender } = render(
      <MessageMarkdown content="![截图](attachment:file-1)" />
    )
    fireEvent.click(await screen.findByRole("button", { name: "重试" }))
    await screen.findByText("截图：仍然无法加载")

    rerender(<MessageMarkdown content="![截图](attachment:file-2)" />)
    expect(screen.getByText("图片加载中…")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull()
    expect(await screen.findByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "https://example.com/second"
    )
    expect(acquire).toHaveBeenLastCalledWith("file-2")
  })

  it("ignores an old attachment response after switching images", async () => {
    let resolveFirst!: (result: ReturnType<typeof lease>) => void
    acquire
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve
        })
      )
      .mockResolvedValueOnce(lease("https://example.com/second"))
    const { rerender } = render(
      <MessageMarkdown content="![截图](attachment:file-1)" />
    )
    rerender(<MessageMarkdown content="![截图](attachment:file-2)" />)
    expect(await screen.findByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "https://example.com/second"
    )

    await act(async () => {
      resolveFirst(lease("https://example.com/first"))
    })
    expect(screen.getByRole("img", { name: "截图" })).toHaveAttribute(
      "src",
      "https://example.com/second"
    )
  })

  it("does not allow attachment URLs in links or resolve malformed file references", async () => {
    const { container } = render(
      <MessageMarkdown content="[链接](attachment:file-1)\n\n![非法图片](attachment:../other)\n\n![脚本](javascript:alert)" />
    )
    await waitFor(() => expect(container.querySelector("a")).toBeNull())
    expect(container.querySelector("img")).toBeNull()
    expect(acquire).not.toHaveBeenCalled()
  })

  it("preserves rendered DOM nodes when only the mention resolver changes", () => {
    const { rerender } = render(
      <MessageMarkdown
        content="一段可选择的消息"
        currentUserId="user-1"
        mentionLabelResolver={() => "旧名称"}
      />
    )
    const paragraph = screen.getByText("一段可选择的消息")

    rerender(
      <MessageMarkdown
        content="一段可选择的消息"
        currentUserId="user-1"
        mentionLabelResolver={() => "新名称"}
      />
    )

    expect(screen.getByText("一段可选择的消息")).toBe(paragraph)
  })

  it("renders inline and display LaTeX formulas with KaTeX", () => {
    const { container } = render(
      <MessageMarkdown
        content={"行内公式 $E = mc^2$\n\n$$\n\\frac{a}{b}\n$$"}
      />
    )

    const inlineMath = container.querySelector(
      '[data-slot="markdown-math-inline"]'
    )
    const displayMath = container.querySelector(
      '[data-slot="markdown-math-display"]'
    )
    expect(inlineMath).toHaveClass("max-w-full", "inline-block")
    expect(inlineMath).not.toHaveClass("overflow-x-auto")
    expect(inlineMath?.querySelector(".katex")).not.toBeNull()
    expect(displayMath).toHaveClass(
      "max-w-full",
      "overflow-x-auto",
      "[scrollbar-width:none]"
    )
    expect(displayMath?.querySelector(".katex-display")).not.toBeNull()
  })

  it("falls back to the LaTeX source when a formula is invalid", () => {
    const { container } = render(
      <MessageMarkdown content={"$\\notARealCommand{x}$"} />
    )

    const fallback = container.querySelector("[data-math-error]")
    expect(fallback).toHaveTextContent("\\notARealCommand{x}")
    expect(fallback).toHaveAttribute("title", "LaTeX 公式无法解析")
  })
})
