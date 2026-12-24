import assert from "node:assert/strict"
import test from "node:test"

import type { ClientConversation } from "@/core/models"
import { createMessageSyncBudget } from "../../shared/message-sync-budget.ts"

const conversation = (seq: number, id = "a") => ({ id, lastMessageSeq: seq }) as ClientConversation

test("sync budget skips unchanged, enforces 100 per conversation and in total", () => {
  const budget = createMessageSyncBudget()
  assert.deepEqual(budget.decide(conversation(100), { httpSyncedThroughSeq: 100 }), { type: "skip" })
  assert.deepEqual(budget.decide(conversation(120), { httpSyncedThroughSeq: 100 }), {
    type: "after",
    afterSeq: 100,
    targetSeq: 120,
  })
  assert.deepEqual(budget.decide(conversation(200), { httpSyncedThroughSeq: 100 }), { type: "skip" })
  assert.deepEqual(budget.decide(conversation(180, "b"), { httpSyncedThroughSeq: 100 }), {
    type: "after",
    afterSeq: 100,
    targetSeq: 180,
  })
  assert.deepEqual(budget.decide(conversation(1, "c"), undefined), { type: "skip" })
  assert.deepEqual(createMessageSyncBudget().decide(conversation(200), { httpSyncedThroughSeq: 100 }), {
    type: "after",
    afterSeq: 100,
    targetSeq: 200,
  })
  assert.deepEqual(createMessageSyncBudget().decide(conversation(201), { httpSyncedThroughSeq: 100 }), {
    type: "skip",
  })
  assert.deepEqual(createMessageSyncBudget().decide(conversation(101), undefined), { type: "skip" })
  assert.deepEqual(createMessageSyncBudget().decide(conversation(100), { httpSyncedThroughSeq: 0 }), {
    type: "latest",
    limit: 20,
  })
})
