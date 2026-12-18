import { ESLint } from "eslint"
import { expect, it } from "vitest"

const eslint = new ESLint()

it.each([
  ["components/ui/image.tsx", 'import { useSdk } from "../../sdk/context"'],
  ["sdk/session.ts", 'export * from "@/pages/chat-page"'],
  ["lib/data.ts", 'import("@/components/conversation-panel")'],
  ["features/chat/send.ts", 'import "@/test/legacy-message-http"'],
  ["lib/api.ts", 'fetch(`/api/client/conversations/${id}/messages?limit=20`)'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/files")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/read")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/m/reactions")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/m/choice-response")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/m/revoke")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/choices/query")'],
  ["lib/api.ts", 'fetch("/api/client/conversations/abc/messages/reactions/query")'],
])("阻止越界调用：%s %s", async (file, code) => {
  const [result] = await eslint.lintText(code, { filePath: "src/" + file })
  expect(result.messages.map((m) => m.ruleId)).toContain("web/boundaries")
})

it("允许独立业务和表情参与者查询", async () => {
  const [result] = await eslint.lintText(
    'fetch("/api/client/conversations/abc/projects/p"); fetch("/api/client/conversations/abc/messages/m/reactions/users")',
    { filePath: "src/lib/api.ts" }
  )
  expect(result.messages).toEqual([])
})
