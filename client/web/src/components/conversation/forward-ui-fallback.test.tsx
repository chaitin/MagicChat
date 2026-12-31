import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { MessageBodyRenderer } from "../../features/chat/messages/message-body"
import { normalizeMessage } from "@/lib/client-api/message-normalizers"
import type {
  ForwardBundleItemBodyResponse,
  MessageBodyResponse,
} from "@/lib/client-api/types"
import fixtures from "../../../../shared/fixtures/ui-forward-fallbacks.json"

vi.mock("@/components/message-action-menu", () => ({
  MessageActionMenu: ({ children }: { children: ReactNode }) => children,
  MessageMoreActionsMenu: () => null,
}))

function item(body: ForwardBundleItemBodyResponse, summary: string) {
  return {
    body,
    summary,
    sender_name: "原应用",
    sender_type: "app",
    sent_at: "2026-01-01T00:00:00Z",
  }
}
function normalize(body: MessageBodyResponse) {
  return normalizeMessage({
    body,
    id: "message",
    conversation_id: "conversation",
    seq: 1,
    created_at: "2026-01-01T00:00:00Z",
    sender: { type: "user", id: "sender" },
    summary: "整条摘要",
  })
}

describe("unknown UI items in forwarded chat records", () => {
  for (const fixture of fixtures) {
    it(`keeps the chat record usable for ${fixture.name}`, async () => {
      const raw: MessageBodyResponse = {
        type: "forward_bundle",
        item_count: 3,
        items: [
          item({ type: "text", content: "有效相邻正文" }, "相邻正文摘要"),
          item(fixture.body as ForwardBundleItemBodyResponse, fixture.summary),
          item(
            {
              type: "ui",
              version: 1,
              blocks: [{ type: "text", text: "有效 UI 正文" }],
            },
            "有效 UI 摘要"
          ),
        ],
      }
      const value = normalize(raw)
      expect(value.body.type).toBe("forward_bundle")

      if (value.body.type !== "forward_bundle") throw new Error("bundle lost")
      expect(value.body.items[1].body).toEqual({
        type: "unsupported",
        summary: fixture.summary,
      })
      expect(value.body.items[0].body).toEqual({
        type: "text",
        content: "有效相邻正文",
      })
      expect(value.body.items[2].body.type).toBe("ui")
      render(
        <MessageBodyRenderer
          body={value.body}
          currentUserId="me"
          mentionLabelResolver={() => undefined}
        />
      )
      fireEvent.click(screen.getByRole("button", { name: /聊天记录/ }))
      const record = await screen.findByRole("dialog")
      expect(within(record).getByText("有效相邻正文")).toBeInTheDocument()
      expect(within(record).getByText("有效 UI 正文")).toBeInTheDocument()
      expect(within(record).getByText(fixture.summary)).toBeInTheDocument()
      expect(within(record).queryByRole("link")).not.toBeInTheDocument()
      expect(
        within(record).queryByRole("button", { name: /未知控件|危险控件|提交/ })
      ).not.toBeInTheDocument()
      expect(
        within(record).queryByText("不可部分展示的正文")
      ).not.toBeInTheDocument()
    })

    it(`preserves nested record structure and item summaries for ${fixture.name}`, () => {
      const nested = {
        type: "forward_bundle" as const,
        item_count: 2,
        items: [
          item(fixture.body as ForwardBundleItemBodyResponse, fixture.summary),
          item({ type: "image", file_id: "valid-image" }, "图片摘要"),
        ],
      }
      const value = normalize({
        type: "forward_bundle",
        item_count: 2,
        items: [
          item(nested, "子记录摘要"),
          item({ type: "text", content: "父记录正文" }, "父摘要"),
        ],
      })
      expect(value.body.type).toBe("forward_bundle")
      if (value.body.type !== "forward_bundle")
        throw new Error("parent bundle lost")
      const child = value.body.items[0].body
      expect(child.type).toBe("forward_bundle")
      if (child.type !== "forward_bundle") throw new Error("nested bundle lost")
      expect(child.items[0].body).toEqual({
        type: "unsupported",
        summary: fixture.summary,
      })
      expect(child.items[1].body).toEqual({
        type: "image",
        fileId: "valid-image",
      })
    })
  }

  it("keeps forward depth and leaf-count limits around unsupported UI items", () => {
    const unknown = fixtures[0].body as ForwardBundleItemBodyResponse
    const many = {
      type: "forward_bundle" as const,
      item_count: 50,
      items: Array.from({ length: 50 }, () => item(unknown, "摘要")),
    }
    expect(normalize(many).body.type).toBe("forward_bundle")
    expect(
      normalize({
        type: "forward_bundle",
        item_count: 2,
        items: [item(many, "嵌套"), item(unknown, "另一个")],
      }).body.type
    ).toBe("unsupported")
    let deep: ForwardBundleItemBodyResponse = unknown
    for (let i = 0; i < 6; i++)
      deep = {
        type: "forward_bundle",
        item_count: 1,
        items: [item(deep, "嵌套")],
      }
    expect(normalize(deep).body.type).toBe("unsupported")
  })
})
