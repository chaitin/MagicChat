import { test } from "node:test"
import assert from "node:assert/strict"
import { directActions } from "../src/features/conversation-details/direct-actions.ts"
import type { SDKSession } from "../src/adapters/sdk/contracts.ts"

function fixture() {
  const abort = new AbortController()
  const writes: unknown[] = []
  const peer = { id: "other", type: "user" }
  const client = {
    conversations: {
      async get() {
        return { type: "direct", id: "room", entityProfile: peer }
      },
    },
    async request(input: { method: string; body?: unknown }) {
      writes.push(input)
      return input.method === "POST"
        ? {
            report: {
              conversation_id: "room",
              reported_user_id: "other",
              id: "report",
              created_at: "now",
              reason: "spam",
            },
          }
        : { user_id: "other", blocked: input.method === "PUT", blocked_at: "now" }
    },
  } as unknown as SDKSession["client"]
  return { abort, peer, writes, api: directActions(client, "me", "room", "other", abort.signal) }
}
const input = { conversationId: "room", description: "  测试描述  ", reason: "spam" } as const
test("黑名单、举报只调用 SDK 业务通道，区分拉黑、解除和举报目标", async () => {
  const { api, writes } = fixture()
  assert.equal(await api.block(), false)
  assert.equal(await api.block(true), true)
  assert.equal(await api.block(false), false)
  await api.report(input)
  assert.deepEqual(writes, [
    ...["GET", "PUT", "DELETE"].map((method) => ({ method, path: "/blocked-users/other" })),
    {
      method: "POST",
      path: "/conversations/room/reports",
      body: { reason: "spam", description: "测试描述" },
    },
  ])
})
test("会话错配、对端改变、描述超长或复核期间退出，不提交黑名单和举报", async () => {
  const { api, writes, abort, peer } = fixture()
  await assert.rejects(api.report({ ...input, conversationId: "another" }))
  await assert.rejects(api.report({ ...input, description: "字".repeat(501) }))
  peer.id = "other2"
  await assert.rejects(api.block(true))
  await assert.rejects(api.report(input))
  peer.id = "other"
  const pending = api.report(input)
  abort.abort()
  await assert.rejects(pending)
  assert.deepEqual(writes, [])
})
