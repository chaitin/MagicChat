import { test } from "node:test"
import assert from "node:assert/strict"
import type { ForwardRequest, ForwardReceipt } from "../src/adapters/sdk/contracts.ts"
import { createForwardBatch, forwardableIds } from "../src/features/send-to/forward-batch.ts"
import type { ClientMessage } from "../src/core/models.ts"

test("多目标转发失败或等待超时，只用同一请求键重试尚未确认的目标", async () => {
  const calls: ForwardRequest[] = []
  const gate = Promise.withResolvers<ForwardReceipt>()
  const batch = createForwardBatch(
    {
      async forward(input) {
        calls.push(input)
        if (calls.length === 1) return gate.promise
        if (calls.length === 2) throw Error("timeout")
        return {
          clientForwardId: "key",
          results: [{ conversationId: "b", status: "sent", syncPending: false }],
        }
      },
    },
    "room",
    ["mid"],
    ["a", "b", "a"],
    "key",
  )
  const first = batch.submit()
  await batch.submit()
  assert.equal(calls.length, 1)
  gate.resolve({
    clientForwardId: "key",
    results: [
      { conversationId: "b", status: "failed" },
      { conversationId: "a", status: "sent", syncPending: true },
    ],
  })
  await first
  assert.deepEqual(batch.status(), { sent: 1, remaining: ["b"], pendingSync: true })
  await assert.rejects(batch.submit(), /timeout/)
  await batch.submit()
  await batch.submit()
  assert.deepEqual(
    calls.map((c) => c.targetConversationIds),
    [["a", "b"], ["b"], ["b"]],
  )
  assert.ok(
    calls.every(
      (c) =>
        c.clientForwardId === "key" &&
        c.messageIds[0] === "mid" &&
        c.sourceConversationId === "room" &&
        c.mode === "separate",
    ),
  )
  assert.deepEqual(batch.status(), { sent: 2, remaining: [], pendingSync: true })
})

test("空选择和超过 20 个会话的转发不发起请求", () => {
  const api = {
    async forward() {
      return assert.fail()
    },
  }
  for (const ids of [[], Array.from({ length: 21 }, (_, i) => String(i))])
    assert.throws(() => createForwardBatch(api, "room", ["mid"], ids, "key"), /invalid_forward/)
})

test("多选只接受同一会话已确认的普通消息，撤回、系统、虚拟和待发内容不进入批次", () => {
  const row = (seq: number, patch: Partial<ClientMessage> = {}) =>
    ({
      seq,
      id: String(seq),
      conversationId: "room",
      body: { type: "text", content: "测试" },
      sender: { type: "user", id: "me" },
      ...patch,
    }) as ClientMessage
  const rows = [
    row(8),
    row(7, { conversationId: "another" }),
    row(6, { virtualType: "topic_source" }),
    row(5, { body: { type: "revoked" } }),
    row(4, { sender: { type: "system", id: "" } }),
    row(3, { body: { type: "sticker", stickerId: "builtin:0002" } }),
    row(1),
    row(0),
  ]
  assert.deepEqual([...forwardableIds(rows, "room")], ["1", "3", "8"])
})

test("合并转发固定源消息、顺序、模式和请求键；单条合并或超过 50 条在提交前拒绝", async () => {
  const calls: ForwardRequest[] = []
  const api = {
    async forward(input: ForwardRequest) {
      calls.push(input)
      return {
        clientForwardId: "key",
        results: [
          { conversationId: calls.length === 1 ? "a" : "b", status: "sent" as const, syncPending: false },
        ],
      }
    },
  }
  const ids = ["m1", "m2"]
  const job = createForwardBatch(api, "source", ids, ["a", "b"], "key", "merged")
  await job.submit()
  ids.reverse()
  await job.submit()
  assert.deepEqual(
    calls.map((c) => c.targetConversationIds),
    [["a", "b"], ["b"]],
  )
  for (const call of calls) {
    assert.deepEqual(call.messageIds, ["m1", "m2"])
    assert.equal(call.mode, "merged")
    assert.equal(call.clientForwardId, "key")
  }
  for (const sources of [[], ["m1", "m1"], Array.from({ length: 51 }, (_, i) => String(i))])
    assert.throws(() => createForwardBatch(api, "source", sources, ["a"], "key", "merged"), /invalid_forward/)
})
