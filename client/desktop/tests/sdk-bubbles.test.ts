import assert from "node:assert/strict"
import test from "node:test"
import { displayMessage, displayPending } from "../src/renderer/features/chat/sdk-display-model.ts"
import { mediaIndex } from "../src/main/sdk/media-index.ts"
import { details } from "../src/main/sdk/chat-actions.ts"
import type { ReadMessage, ReadPage } from "../src/shared/sdk-chat.ts"
import { readConfirmedBody } from "../../sdk/typescript/portable/message-body.ts"

const row = {
  id: "message",
  seq: 9,
  author: "甲",
  time: "2026-01-01T00:00:00Z",
  mine: false,
  text: "[图片] 附图",
  kind: "summary",
} satisfies ReadMessage

test("正式气泡投影保留 UI 选择状态、资源键和嵌套转发资源，撤回后清除", () => {
  const fileId = "11111111-1111-4111-8111-111111111111"
  const rich: Extract<NonNullable<ReadMessage["rich"]>, { type: "ui" }> = {
    type: "ui",
    version: 1,
    blocks: [{ type: "image", file_id: fileId, alt: "图片", width: 100, height: 100 }],
  }
  const uiAssets = { [fileId]: { key: "authorized-key", kind: "image", name: "图片" } } as const
  const uiChoice = { answer: ["a"], status: "ready" } as const
  const source: ReadMessage = {
    ...row,
    rich: structuredClone(rich),
    uiAssets,
    uiChoice: { ...uiChoice, answer: [...uiChoice.answer] },
  }
  const shown = displayMessage(source, "room", "me")
  assert.deepEqual(shown.uiChoice, source.uiChoice)
  assert.deepEqual(shown.uiAssets, uiAssets)
  const revoked = displayMessage({ ...source, kind: "revoked" }, "room", "me")
  assert.equal(revoked.uiChoice, undefined)
  assert.equal(revoked.uiAssets, undefined)
  const nested = displayMessage(
    { ...row, bundle: [{ ...row, bundle: [{ ...source, kind: "summary" }] }] },
    "room",
    "me",
  )
  assert.equal(nested.body.type, "forward_bundle")
  if (nested.body.type !== "forward_bundle") throw Error("missing bundle")
  const child = nested.body.items[0].body
  assert.equal(child.type, "forward_bundle")
  if (child.type !== "forward_bundle") throw Error("missing nested bundle")
  assert.deepEqual(child.items[0].uiAssets, uiAssets)
})

test("UI 图片沿用当前展示页的资源授权，撤回后收回已签发的资源键", () => {
  const index = mediaIndex(() => true)
  const fileId = "11111111-1111-4111-8111-111111111111"
  const parsedBody = readConfirmedBody({
    type: "ui",
    version: 1,
    blocks: [{ type: "image", file_id: fileId, alt: "图片说明", width: 220, height: 150 }],
  })
  assert.equal(parsedBody?.type, "ui")
  const message = {
    id: row.id,
    seq: row.seq,
    localId: 1,
    conversationId: "room",
    conversation_id: "room",
    sendStatus: "sent" as const,
    parsedBody,
  }
  const page: ReadPage = { messages: [{ ...row }], before: false, after: false, gap: false }
  index.page(page, [message], "me", "room")
  const item = page.messages[0].uiAssets?.[fileId]
  assert.ok(item)
  assert.notEqual(item.key, fileId)
  assert.throws(() => index.find(fileId))
  const asset = index.find(item.key)
  assert.deepEqual(asset.source, { type: "remote", fileId })
  assert.deepEqual(index.keysForFile(fileId), [item.key])
  index.page({ ...page, messages: [{ ...row, kind: "revoked" }] }, [message], "me", "room")
  assert.equal(asset.controller.signal.aborted, true)
  assert.throws(() => index.find(item.key))
  assert.deepEqual(index.keysForFile(fileId), [])
})

test("SDK 转发媒体投影保留未知 UI 的原样摘要和相邻有效 UI 内容", () => {
  const index = mediaIndex(() => true)
  const summary = "**升级后查看** {(@user/all)} https://example.com"
  const parsedBody = readConfirmedBody({
    type: "forward_bundle",
    item_count: 2,
    items: [
      {
        sender_name: "应用",
        sender_type: "app",
        sent_at: row.time,
        summary,
        body: { type: "ui", version: 2, blocks: [] },
      },
      {
        sender_name: "应用",
        sender_type: "app",
        sent_at: row.time,
        summary: "公开正文",
        body: { type: "ui", version: 1, blocks: [{ type: "text", text: "公开正文" }] },
      },
    ],
  })
  assert.equal(parsedBody?.type, "forward_bundle")
  const page: ReadPage = { messages: [{ ...row }], before: false, after: false, gap: false }
  index.page(
    page,
    [
      {
        id: row.id,
        seq: row.seq,
        localId: 1,
        conversationId: "room",
        conversation_id: "room",
        sendStatus: "sent",
        parsedBody,
      },
    ],
    "me",
    "room",
    () => "不能替换摘要",
  )
  assert.deepEqual(page.messages[0].bundle?.[0], {
    author: "应用",
    time: row.time,
    kind: "summary",
    text: summary,
  })
  assert.equal(page.messages[0].bundle?.[1].rich?.type, "ui")
  assert.equal(page.messages[0].bundle?.[1].text, "公开正文")
})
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
