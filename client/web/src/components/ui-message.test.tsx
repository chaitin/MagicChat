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

describe("choice button interaction", () => {
  const body = (selection: "single" | "multiple", layout: "row" | "column", submit_mode: "immediate" | "confirm" = "confirm"): UIMessage => ({ type: "ui", version: 1, blocks: [{ type: "choice", title: "选择时段", selection, layout, submit_mode, options: [{ id: "a", label: "上午" }, { id: "b", label: "下午" }] }] })
  it("submits immediate single choices once during rapid taps without a confirm button", async () => {
    let finish!: () => void
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    render(<UIMessageCard body={body("single", "row", "immediate")} messageId="immediate" choice={{ answer: [], status: "ready" }} onSubmitChoice={onSubmit} />)
    expect(screen.queryByRole("button", { name: "提交选择" })).toBeNull()
    const option = screen.getByRole("button", { name: "上午" })
    fireEvent.click(option)
    fireEvent.click(screen.getByRole("button", { name: "下午" }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["a"]))
    expect(option).toBeDisabled()
    finish()
  })
  it("allows changing a single draft and submits only after confirmation", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<UIMessageCard body={body("single", "column")} messageId="confirm" choice={{ answer: [], status: "ready" }} onSubmitChoice={onSubmit} />)
    fireEvent.click(screen.getByRole("radio", { name: "上午" }))
    fireEvent.click(screen.getByRole("radio", { name: "下午" }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole("radio", { name: "下午" })).toBeChecked()
    fireEvent.click(screen.getByRole("button", { name: "提交选择" }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["b"]))
  })
  it("wraps row checkboxes and submits a multiple draft together", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<UIMessageCard body={body("multiple", "row")} messageId="multiple" choice={{ answer: [], status: "ready" }} onSubmitChoice={onSubmit} />)
    fireEvent.click(screen.getByRole("checkbox", { name: "上午" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "下午" }))
    expect(screen.getByRole("checkbox", { name: "上午" }).closest("div")).toHaveStyle({ flexDirection: "row", flexWrap: "wrap" })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "提交选择" }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["a", "b"]))
  })
  it("keeps pending immediate choices locked and retries only the original answer", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<UIMessageCard body={body("single", "row", "immediate")} messageId="retry" choice={{ answer: [], pending: ["a"], status: "confirming" }} onSubmitChoice={onSubmit} />)
    expect(screen.getByRole("button", { name: "下午" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "重试原选择" }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["a"]))
  })

  it.each(["single", "multiple"] as const)("emphasizes a colored %s option without selecting it or changing its answer", async (selection) => {
    const definition = body(selection, "row")
    const choice = definition.blocks[0]
    if (choice.type !== "choice") throw new Error("missing choice")
    choice.options[0].color = "red"
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<UIMessageCard body={definition} messageId="color" choice={{ answer: [], status: "ready" }} onSubmitChoice={onSubmit} />)
    const input = screen.getByRole(selection === "single" ? "radio" : "checkbox", { name: "上午" })
    const option = input.closest("label")!
    expect(option).toHaveAttribute("data-highlighted", "true")
    expect(option).toHaveAttribute("data-checked", "false")
    expect(option.style.getPropertyValue("--choice-ink-light")).toBe("#991b1b")
    expect(option.style.getPropertyValue("--choice-ink-dark")).toBe("#f3dfe4")
    const mark = option.querySelector(".ui-choice-mark")
    expect(mark).not.toBeNull()
    expect(mark!.nextElementSibling).toHaveClass("ui-choice-label")
    const before = option.getAttribute("style")
    fireEvent.click(input)
    expect(option).toHaveAttribute("data-checked", "true")
    expect(option.getAttribute("style")).toBe(before)
    expect(option.querySelector(".ui-choice-mark")).toBe(mark)
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "提交选择" }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["a"]))
  })
})
