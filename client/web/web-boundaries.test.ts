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
])("阻止越界调用：%s %s", async (file, code) => {
  const [result] = await eslint.lintText(code, { filePath: "src/" + file })
  expect(result.messages.map((m) => m.ruleId)).toContain("web/boundaries")
})

it("允许独立业务和消息回应接口", async () => {
  const [result] = await eslint.lintText(
    'fetch("/api/client/conversations/abc/projects/p"); fetch("/api/client/conversations/abc/messages/m/reactions")',
    { filePath: "src/lib/api.ts" }
  )
  expect(result.messages).toEqual([])
})
