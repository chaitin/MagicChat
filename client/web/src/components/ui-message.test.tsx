import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { UIMessageCard } from "./ui-message"
import { normalizeMessage } from "@/lib/client-api/message-normalizers"
import { readUIMessage, type UIMessage } from "../../../sdk/typescript/ui-message.ts"
import fixtures from "../../../shared/fixtures/ui-messages.json"
import complexity from "../../../shared/fixtures/ui-markdown-complexity.json"
import staticBoundary from "../../../shared/fixtures/ui-static-choice-boundary.json"
afterEach(() => vi.restoreAllMocks())
describe("application UI messages", () => {
  it("preserves checked and unchecked Markdown tasks as read-only controls", () => {
    render(
      <UIMessageCard
        body={{
          type: "ui",
          version: 1,
          blocks: [
            { type: "markdown", text: "- [x] 已完成事项\n- [ ] 待办事项" },
          ],
        }}
      />
    )
    const completed = screen.getByRole("checkbox", { name: "已完成" })
    const pending = screen.getByRole("checkbox", { name: "待办" })
    expect(completed).toBeChecked()
    expect(pending).not.toBeChecked()
    for (const input of [completed, pending]) {
      expect(input).toBeDisabled()
      expect(input).toHaveAttribute("readonly")
      fireEvent.click(input)
    }
    expect(completed).toBeChecked()
    expect(pending).not.toBeChecked()
    expect(screen.getByText("已完成事项")).toBeInTheDocument()
    expect(screen.getByText("待办事项")).toBeInTheDocument()
  })
  it("renders a card and its choice when its URL has non-UTF-8 escaped bytes", () => {
    const body: UIMessage = {
      type: "ui",
      version: 1,
      blocks: [
        { type: "button", title: "保留入口", url: "https://example.com/%E9" },
        {
          type: "choice",
          title: "问题",
          selection: "single",
          options: [
            { id: "a", label: "甲" },
            { id: "b", label: "乙" },
          ],
        },
      ],
    }
    render(<UIMessageCard body={body} />)
    expect(screen.getByRole("button", { name: "保留入口" })).toBeInTheDocument()
    expect(screen.getAllByRole("radio")).toHaveLength(2)
  })
  it("renders a server-valid 20 by 20 table together with the card's controls", () => {
    const body: UIMessage = {
      type: "ui",
      version: 1,
      blocks: [
        { type: "markdown", text: complexity[0].source },
        { type: "button", title: "保留入口", url: "https://example.com" },
      ],
    }
    const value = normalizeMessage({
      id: "m",
      conversation_id: "c",
      created_at: "now",
      seq: 1,
      sender: { type: "app", id: "a" },
      body,
      summary: "回退摘要",
    })
    expect(value.body.type).toBe("ui")
    render(<UIMessageCard body={body} />)
    expect(screen.getAllByRole("row")).toHaveLength(20)
    expect(screen.getAllByRole("columnheader")).toHaveLength(20)
    expect(screen.getAllByRole("cell")).toHaveLength(380)
    expect(screen.getByRole("button", { name: "保留入口" })).toBeInTheDocument()
  })
  it("displays a full-budget static choice copy without dropping text or restoring a choice", () => {
    const body = staticBoundary.stored as UIMessage
    expect(readUIMessage(body)).not.toBeNull()
    render(<UIMessageCard body={body} />)
    expect(
      screen.getByText(
        body.blocks[0].type === "text" ? body.blocks[0].text : ""
      )
    ).toBeInTheDocument()
    expect(document.querySelector("section")?.textContent).toContain("（多选）")
    expect(
      document.querySelector("section")?.textContent?.split("• ")
    ).toHaveLength(21)
    expect(screen.queryByRole("radio")).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  })
  it("uses the same fixtures, preserves plain markers and never interprets mentions", () => {
    for (const raw of fixtures.stored) expect(readUIMessage(raw)).not.toBeNull()
    const body: UIMessage = {
      type: "ui",
      version: 1,
      blocks: [{ type: "text", text: "保留 **星号** {(@user/all)}" }],
    }
    render(<UIMessageCard body={body} />)
    expect(screen.getByText("保留 **星号** {(@user/all)}")).toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })
  it("keeps default and explicit center alignment at the same card width", () => {
    const first = render(
      <UIMessageCard body={fixtures.stored[2] as UIMessage} />
    )
    const width = first.container.querySelector("section")?.style.width
    const alignment = screen.getByRole("button", { name: "入口" }).style
      .justifyContent
    first.unmount()
    render(<UIMessageCard body={fixtures.stored[3] as UIMessage} />)
    expect(document.querySelector("section")?.style.width).toBe(width)
    expect(
      screen.getByRole("button", { name: "入口" }).style.justifyContent
    ).toBe(alignment)
  })
  it("shows a Punycode hostname and full URL before opening any link", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null)
    render(
      <UIMessageCard
        body={{
          type: "ui",
          version: 1,
          blocks: [
            {
              type: "button",
              title: "查看",
              url: "https://例子.测试/path?q=1",
            },
          ],
        }}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "查看" }))
    expect(open).not.toHaveBeenCalled()
    expect(
      await screen.findByText("xn--fsqu00a.xn--0zwm56d")
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "打开浏览器" }))
    expect(open).toHaveBeenCalledWith(
      "https://xn--fsqu00a.xn--0zwm56d/path?q=1",
      "_blank",
      "noopener,noreferrer"
    )
  })
  it("falls back the entire body for future versions or invalid Markdown", () => {
    for (const body of [
      { type: "ui", version: 2, blocks: [] },
      {
        type: "ui",
        version: 1,
        blocks: [
          { type: "markdown", text: "<script>run()</script>" },
          { type: "button", title: "提交", url: "https://example.com" },
        ],
      },
    ]) {
      const message = normalizeMessage({
        id: "m",
        conversation_id: "c",
        created_at: "now",
        seq: 1,
        sender: { type: "app", id: "a" },
        body: body as UIMessage,
        summary: "服务器摘要",
      })
      expect(message.body).toEqual({
        type: "unsupported",
        summary: "服务器摘要",
      })
    }
  })
})
