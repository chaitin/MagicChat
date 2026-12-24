import assert from "node:assert/strict"
import test from "node:test"
import { normalizeClientMessage } from "@/data/messages/message-normalizer"

test("仅有 ID 时，消息回应和引用仍可解析用户", () => {
  const message = normalizeClientMessage({
    body: { content: "hello", type: "text" },
    conversation_id: "conversation-1",
    created_at: "2026-08-11T10:00:00Z",
    id: "message-1",
    reactions: [
      {
        count: 1,
        reacted_by_me: false,
        text: "👍",
        users: [{ id: "user-2" }],
      },
    ],
    reply_to: {
      id: "message-previous",
      sender: { id: "user-2", type: "user" },
      seq: 0,
      summary: "previous message",
    },
    sender: { id: "user-2", type: "user" },
    seq: 1,
  })

  assert.deepEqual(message.reactions[0]?.users, [{ id: "user-2", name: "" }])
  assert.deepEqual(message.replyTo?.sender, {
    id: "user-2",
    name: "",
    type: "user",
  })
})
