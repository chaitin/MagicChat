import assert from "node:assert/strict"
import test from "node:test"
import { replayMessageUpdates } from "../../shared/message-update-replay.ts"

test("sequence snapshots omit pagination options and commit before advancing the cursor", async () => {
  let cursor = 0
  const message = { conversation_id: "chat", id: "meeting", seq: 100 }
  await replayMessageUpdates({
    conversationIds: ["chat"],
    cursor: () => cursor,
    request: async (path, body) => {
      if (path.includes("/state?")) return { conversations: [{ id: "chat", last_event_seq: 2 }] }
      if (path.endsWith("/events")) return {
        conversations: [{ id: "chat", events: [{ seq: 1, message_seq: 100 }, { seq: 2, message_seq: 100 }], next_seq: 2, through_seq: 2 }],
      }
      assert.equal(path, "/api/client/v2/sync/messages")
      // The server rejects seqs combined with limit or range pagination.
      assert.deepEqual(body, { conversations: [{ id: "chat", seqs: [100] }] })
      assert.equal(cursor, 0)
      return { conversations: [{ id: "chat", messages: [message] }] }
    },
    commit: (_id, messages, removed, through) => {
      assert.deepEqual(messages, [message])
      assert.deepEqual(removed, [])
      cursor = through
    },
  })
  assert.equal(cursor, 2)
})

test("event replay resumes after the last committed page when a later snapshot fails", async () => {
  let cursor = 0,
    fail = true
  const requested: number[] = [],
    committed: number[] = []
  const input = {
    conversationIds: ["chat"],
    cursor: () => cursor,
    request: async (path: string, body?: any) => {
      if (path.includes("/state?")) return { conversations: [{ id: "chat", last_event_seq: 4 }] }
      const task = body.conversations[0]
      if (path.endsWith("/events")) {
        requested.push(task.after_seq)
        const next = task.after_seq === 0 ? 2 : 4
        return {
          conversations: [
            {
              id: "chat",
              events: [{ seq: next, message_seq: next / 2 }],
              next_seq: next,
              through_seq: 4,
            },
          ],
        }
      }
      if (task.seqs[0] === 2 && fail) throw new Error("offline")
      return {
        conversations: [
          {
            id: "chat",
            messages: [{ conversation_id: "chat", seq: task.seqs[0], id: "m" + task.seqs[0] }],
          },
        ],
      }
    },
    commit: (_id: string, messages: any[], _removed: number[], through: number) => {
      committed.push(messages[0].seq)
      cursor = through
    },
  }
  await assert.rejects(replayMessageUpdates(input), /offline/)
  assert.equal(cursor, 2)
  fail = false
  await replayMessageUpdates(input)
  assert.equal(cursor, 4)
  assert.deepEqual(requested, [0, 2, 2])
  assert.deepEqual(committed, [1, 2])
})

for (const mode of ["cancelled", "other-conversation"] as const)
  test(`update replay rejects ${mode} snapshots before committing`, async () => {
    let current = true,
      commits = 0
    const work = replayMessageUpdates({
      conversationIds: ["chat"],
      cursor: () => 0,
      isCurrent: () => current,
      request: async (path) => {
        if (path.includes("/state?")) return { conversations: [{ id: "chat", last_event_seq: 1 }] }
        if (path.endsWith("/events"))
          return {
            conversations: [
              { id: "chat", events: [{ seq: 1, message_seq: 1 }], next_seq: 1, through_seq: 1 },
            ],
          }
        if (mode === "cancelled") current = false
        return {
          conversations: [
            {
              id: "chat",
              messages: [
                { conversation_id: mode === "cancelled" ? "chat" : "other", id: "m", seq: 1 },
              ],
            },
          ],
        }
      },
      commit: () => {
        commits++
      },
    })
    if (mode === "cancelled") await work
    else await assert.rejects(work, /Invalid update message/)
    assert.equal(commits, 0)
  })
