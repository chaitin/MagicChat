import { normalizeClientMessageBody } from "@/lib/client-api/message-normalizers"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { describe, expect, it } from "vitest"

import { MessageCard } from "@/components/message-card"
import type { ClientCardMessageBody } from "@/lib/client-data-api"

describe("MessageCard", () => {
  it("renders task status, dot icon and priority without assignee or due date", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000"
    const { container } = renderCard({
      ...createCard("jiying://task/" + id + "/" + id),
      title: "任务 - 发布",
      description:
        "状态: 进行中\n优先级: 高优先级\n负责人: 张三\n截止日期: 2026-07-20",
    })
    expect(screen.getByText("发布")).toBeInTheDocument()
    expect(screen.getByText("进行中")).toBeInTheDocument()
    expect(screen.getByText("高优先级")).toBeInTheDocument()
    expect(container.querySelectorAll("svg")).toHaveLength(2)
    expect(screen.queryByText(/张三/)).not.toBeInTheDocument()
    expect(screen.getByRole("link")).toHaveClass("flex", "items-center")
  })
  it.each([
    [
      "姓名: 王明\n昵称: 小王\n手机号: 13800138000\n邮箱: user@example.com",
      "user@example.com",
    ],
    ["姓名: 王明\n昵称: 小王\n手机号: 13800138000", "13800138000"],
    ["姓名: 王明\n昵称: 小王", "小王"],
    ["姓名: 王明", "王明"],
  ])("renders one-line contact summary %s", (description, expected) => {
    const { container } = renderCard({
      ...createCard("jiying://contact/550e8400-e29b-41d4-a716-446655440000"),
      description,
    })
    expect(screen.getByText(expected)).toHaveClass("truncate")
    expect(container.querySelectorAll("svg")).toHaveLength(1)
  })
  it("uses fallback for blank app descriptions", () => {
    renderCard({
      ...createCard("jiying://app/550e8400-e29b-41d4-a716-446655440000"),
      description: " ",
    })
    expect(screen.getByText("暂无说明")).toHaveClass("truncate")
  })
  it("does not invent priority for old task cards", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000"
    const { container } = renderCard({
      ...createCard("jiying://task/" + id + "/" + id),
      description: "状态: 待办",
    })
    expect(screen.getByText("待办")).toBeInTheDocument()
    expect(container.querySelectorAll("svg")).toHaveLength(1)
  })

  it.each([
    ["jiying://task/a/b", "任务"],
    ["jiying://contact/a", "联系人"],
    ["jiying://app/a", "应用"],
    ["jiying://group/a", "群聊"],
    ["/projects/project-1", "项目"],
  ])("hides entity title prefix for %s", (url, label) => {
    renderCard({ ...createCard(url), title: label + " - 示例" })
    expect(screen.getByText("示例")).toBeInTheDocument()
    expect(screen.queryByText(label + " - 示例")).not.toBeInTheDocument()
  })

  it.each([
    ["contact", "user"],
    ["app", "app"],
    ["group", "group"],
  ])("routes %s namecards to the directory", (kind, route) => {
    const id = "550e8400-e29b-41d4-a716-446655440000"
    renderCard(createCard(`jiying://${kind}/${id}`))
    expect(screen.getByRole("link", { name: /查看详情/ })).toHaveAttribute(
      "href",
      `/contacts/${route}/${id}`
    )
  })

  it.each([
    "jiying://contact/not-a-uuid",
    "jiying://task/550e8400-e29b-41d4-a716-446655440000",
    "jiying://app/550e8400-e29b-41d4-a716-446655440000?server=other",
  ])("rejects unsupported namecard URL %s", (url) => {
    renderCard(createCard(url))
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })

  it.each([
    "jiying://task/550e8400-e29b-41d4-a716-446655440000/550e8400-e29b-41d4-a716-446655440001",
    "/projects/550e8400-e29b-41d4-a716-446655440000?taskId=550e8400-e29b-41d4-a716-446655440001",
  ])("routes task card %s to project details", (url) => {
    renderCard(createCard(url))
    expect(screen.getByRole("link", { name: /查看详情/ })).toHaveAttribute(
      "href",
      "/projects/550e8400-e29b-41d4-a716-446655440000?taskId=550e8400-e29b-41d4-a716-446655440001"
    )
  })

  it.each([
    "jiying://task/550e8400-e29b-41d4-a716-446655440000/550e8400-e29b-41d4-a716-446655440001?server=other",
    "jiying://task/550e8400-e29b-41d4-a716-446655440000/550e8400-e29b-41d4-a716-446655440001/extra",
  ])("rejects malformed task card %s", (url) => {
    renderCard(createCard(url))
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })

  it("renders an internal action as a router link", () => {
    renderCard(createCard("/projects/project-1?taskId=task-1"))

    expect(screen.getByText("任务标题")).toHaveClass("truncate")
    expect(screen.getByText("任务说明")).toHaveClass(
      "line-clamp-3",
      "break-all",
      "whitespace-pre-wrap"
    )
    expect(screen.getByText("任务说明")).not.toHaveClass("truncate")
    expect(
      screen.getByRole("link", { name: "任务标题，查看详情" })
    ).toHaveAttribute("href", "/projects/project-1?taskId=task-1")
  })

  it.each(["http://example.com/tasks/1", "https://example.com/tasks/1"])(
    "opens external URL %s in a new window",
    (url) => {
      renderCard(createCard(url))

      const link = screen.getByRole("link", { name: "任务标题，查看详情" })
      expect(link).toHaveAttribute("href", url)
      expect(link).toHaveAttribute("target", "_blank")
      expect(link).toHaveAttribute("rel", "noopener noreferrer")
    }
  )

  it.each([
    "javascript:alert(1)",
    "data:text/html,test",
    "https:example.com/path",
    "//evil.example/path",
    String.raw`/projects\\evil`,
    String.raw`https://example.com/projects\\evil`,
  ])("disables unsafe action %s", (url) => {
    renderCard(createCard(url))

    expect(
      screen.queryByRole("link", { name: /查看详情/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /查看详情/ })
    ).not.toBeInTheDocument()
  })
})

it.each([
  ["rich", "native", "在线文档"],
  ["xlsx", "native", "在线表格"],
  ["pptx", "native", "在线幻灯片"],
  ["docx", "upload", "Word 文档"],
  ["xlsx", "upload", "Excel 表格"],
  ["pptx", "upload", "PowerPoint 演示文稿"],
  ["md", undefined, "Markdown 文档"],
  ["pdf", undefined, "PDF 文档"],
] as const)(
  "document card shows %s/%s with its own type and keeps its resource target",
  (format, source, label) => {
    const normalized = normalizeClientMessageBody({
      type: "card",
      title: "一份很长的产品规划与团队协作文件",
      description: label,
      url: "/documents/external/docs/roadmap",
      format,
      source,
    })
    if (normalized.type !== "card")
      throw new Error("document card was not normalized")
    expect(normalized.format).toBe(format)
    expect(normalized.source).toBe(source)
    const { container } = renderCard(normalized)
    expect(screen.getByText(label)).toBeInTheDocument()
    expect(container.querySelector("[data-resource-card]")).not.toBeNull()
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/documents/external/docs/roadmap"
    )
    expect(screen.getByRole("link")).toHaveAttribute("target", "_blank")
    expect(screen.getByRole("link")).toHaveAttribute(
      "rel",
      "noopener noreferrer"
    )
    expect(screen.getByText("打开文档")).toBeInTheDocument()
  }
)

function renderCard(card: ClientCardMessageBody) {
  return render(
    <MemoryRouter>
      <MessageCard card={card} />
    </MemoryRouter>
  )
}

function createCard(url: string): ClientCardMessageBody {
  return {
    description: "任务说明",
    title: "任务标题",
    type: "card",
    url,
  }
}
