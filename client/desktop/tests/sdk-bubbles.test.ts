import assert from "node:assert/strict"
import test from "node:test"
import { displayMessage, displayPending } from "../src/renderer/features/chat/sdk-display-model.ts"
import { mediaIndex } from "../src/main/sdk/media-index.ts"
import { details } from "../src/main/sdk/chat-actions.ts"
import type { ReadMessage, ReadPage } from "../src/shared/sdk-chat.ts"

const row = {
  id: "message",
  seq: 9,
  author: "甲",
  time: "2026-01-01T00:00:00Z",
  mine: false,
  text: "[图片] 附图",
  kind: "summary",
} satisfies ReadMessage
test("回应气泡按服务端顺序保留首位参与者，单人本人回应兼容只有计数的旧数据", () => {
  const info = details(
    {
      id: row.id,
      seq: row.seq,
      localId: 1,
      sendStatus: "sent",
      conversationId: "room",
      conversation_id: "room",
      sender: { type: "user", id: "sender" },
      parsedBody: { type: "text", content: "样本" },
      reactions: [
        {
          text: "赞",
          count: 2,
          users: [
            { id: "u1", name: "李亚伟", email: "不透传" },
            { id: "u2", name: "第二位" },
          ],
        },
        { text: "笑", count: 1, users: [{ id: "u3" }] },
        { text: "收到", count: 1, reacted_by_me: true },
      ],
    },
    { canSend: true } as Parameters<typeof details>[1],
    "me",
  )
  const { reactions } = displayMessage({ ...row, details: info }, "room", "me")
  assert.equal(reactions[0].count, 2)
  assert.deepEqual(reactions[0].users, [{ type: "user", id: "u1", name: "李亚伟" }])
  assert.deepEqual(reactions[1].users, [{ type: "user", id: "u3", name: "" }])
  assert.deepEqual(reactions[2].users, [{ id: "me", name: "我" }])
})

test("图片气泡使用受控键、尺寸与说明，不能把附件标识和原始字段交给页面", () => {
  const index = mediaIndex(() => true)
  const page: ReadPage = { messages: [{ ...row }], before: false, after: false, gap: false }
  const remote = "private-file-id"
  index.page(
    page,
    [
      {
        id: row.id,
        seq: 9,
        localId: 1,
        conversationId: "room",
        conversation_id: "room",
        sendStatus: "sent",
        attachmentRef: { type: "remote", fileId: remote },
        parsedBody: {
          type: "image",
          fileId: remote,
          width: 220,
          height: 150,
          caption: "附图",
          captionType: "markdown",
        },
      },
    ],
    "me",
    "room",
  )
  const item = displayMessage(page.messages[0], "room", "me")
  assert.equal(item.body.type, "image")
  assert.equal(item.body.fileId, page.messages[0].media?.key)
  assert.equal(item.body.width, 220)
  assert.equal(item.body.height, 150)
  assert.equal(item.body.caption, "附图")
  assert.equal(item.body.captionType, "markdown")
  assert.ok(!JSON.stringify([item, page]).includes(remote))
  assert.equal(
    displayMessage({ ...page.messages[0], kind: "revoked" }, "room", "me").body.type,
    "revoked",
  )
})

test("合并转发、语音、文件和待发视频使用原气泡类型，不渲染重复的文字摘要", () => {
  const file = { key: "token", kind: "file", name: "附件.pdf", sizeBytes: 88 } as const
  const voice = {
    key: "sound",
    kind: "voice",
    name: "语音",
    durationMs: 1234,
    transcript: "转写",
  } as const
  const { body } = displayMessage(
    {
      ...row,
      bundle: [
        { ...row, media: file },
        { ...row, media: voice },
        { ...row, stickerId: "builtin:0001" },
      ],
    },
    "room",
    "me",
  )
  assert.equal(body.type, "forward_bundle")
  assert.deepEqual(
    body.items.map((i) => i.body.type),
    ["file", "voice", "sticker"],
  )
  assert.equal(body.items[1].body.type === "voice" && body.items[1].body.durationMS, 1234)
  const pending = displayPending(
    {
      localId: 8,
      clientMessageId: "key",
      status: "failed",
      text: "[视频]",
      time: 1000,
      media: { kind: "video", key: "local", name: "样本.webm" },
    },
    "room",
    "me",
  )
  assert.equal(pending.body.type, "video")
  assert.equal(pending.deliveryStatus, "failed")
})
