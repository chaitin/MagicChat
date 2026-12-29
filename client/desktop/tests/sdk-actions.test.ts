import { test } from "node:test"
import assert from "node:assert/strict"
import { createMessageActions, details } from "../src/main/sdk/chat-actions.ts"
import type { ReadRoom, ReadPage } from "../src/shared/sdk-chat.ts"
import type { WriteSource } from "../src/main/sdk/chat-writer.ts"
import { randomUUID } from "node:crypto"

const cid = randomUUID(),
  first = randomUUID(),
  second = randomUUID(),
  userId = randomUUID()
const target = { targetId: "account", viewId: "window", requestId: "latest", conversationId: cid }
test("发送人以标准身份判定，身份冲突和撤回不提供消息操作", () => {
  const message = {
    id: first,
    seq: 1,
    localId: 1,
    conversationId: cid,
    conversation_id: cid,
    sendStatus: "sent",
    senderId: userId,
    senderType: "user",
    parsedBody: { type: "text", content: "正文" },
  } as const
  const room = { canSend: true } as ReadRoom
  assert.equal(details(message, room, userId)?.canRevoke, true)
  assert.equal(
    details({ ...message, sender: { type: "user", id: second } }, room, userId),
    undefined,
  )
  assert.equal(details({ ...message, revokedAt: 0 }, room, userId), undefined)
})
function fixture() {
  const room = { id: cid, kind: "group", title: "测试群", floor: 1, canSend: true } as ReadRoom
  const rooms = new Map([cid, first, second].map((id) => [id, { ...room, id }]))
  const rows = Array.from({ length: 3 }, (_, i) => ({
    id: randomUUID(),
    seq: i + 1,
    localId: i + 1,
    sendStatus: "sent" as const,
    conversation_id: cid,
    conversationId: cid,
    sender: { id: userId, type: "user" },
    parsedBody: { type: "text" as const, content: "原文" },
  }))
  const page = { messages: rows.map((r) => ({ id: r.id, seq: r.seq })) } as ReadPage
  const forwarded: Parameters<WriteSource["messages"]["forward"]>[0][] = []
  const restored: unknown[] = [],
    sent: unknown[] = []
  const client = {
    messages: {
      async forward(input: (typeof forwarded)[number]) {
        forwarded.push(input)
        return {
          results: input.targetConversationIds.map((id) => ({
            conversationId: id,
            status: id === second && forwarded.length === 1 ? "failed" : "sent",
            syncPending: id === first,
          })),
        }
      },
      async revoke(_id: string, id: string) {
        return {
          message: {
            ...rows.find((row) => row.id === id),
            revoked_at: "time",
            editable_body: { type: "markdown", content: "恢复原文" },
          },
        }
      },
      async send(value: unknown) {
        sent.push(value)
      },
    },
    topics: {},
  } as unknown as WriteSource
  const editor = {
    current: () => ({ body: null }),
    update: (value: unknown) => restored.push(value),
    sendOther: (_: string, callback: () => unknown) => callback(),
  }
  const session = createMessageActions({
    client,
    userId,
    room: () => room,
    rooms: () => rooms,
    page: () => page,
    editor: () => editor as never,
    sendOther: async (_, dispatch) => {
      await editor.sendOther("media", dispatch)
    },
    label: () => undefined,
  })
  session.update(rows)
  return {
    rows,
    commands: session.commands,
    update: session.update,
    forwarded,
    restored,
    room,
    client,
    sent,
    rooms,
    editor,
  }
}

test("贴图和合并转发不允许回应或创建话题，保留转发、撤回与已有回应", async () => {
  const { rows, room, update, commands } = fixture()
  const row = rows[0]
  const normal = details(row, room, userId)!
  assert.ok(normal.canReact && normal.canStartTopic)
  for (const parsedBody of [
    { type: "sticker" as const, stickerId: "builtin:0002" },
    { type: "forward_bundle" as const, itemCount: 1, items: [] },
  ]) {
    const item = { ...row, parsedBody, reactions: [{ text: "赞", count: 1 }] }
    const rights = details(item, room, userId)!
    assert.equal(rights.canReact, false)
    assert.equal(rights.canStartTopic, false)
    assert.ok(rights.canForward && rights.canRevoke)
    assert.equal(rights.reactions[0].text, "赞")
    update([item])
    const input = { ...target, messageId: row.id }
    await assert.rejects(commands.react({ ...input, text: "好", reacted: true }), {
      code: "invalid_action",
    })
    await assert.rejects(commands.topic({ ...input, action: "create" }), { code: "invalid_action" })
  }
})

test("部分失败仅按原操作键重试失败会话，已确认但本地未同步的目标不重发", async () => {
  const { rows, commands, forwarded } = fixture()
  const plan = {
    messageIds: rows.slice(0, 2).map((m) => m.id),
    targetConversationIds: [first, second],
    mode: "merged" as const,
  }
  const result = await commands.forward({ ...target, plan })
  assert.deepEqual(result.failed, [second])
  assert.ok(result.syncPending)
  const retry = { ...target, retryId: result.retryId! }
  await commands.forward(retry)
  await assert.rejects(commands.forward(retry))
  assert.equal(forwarded.length, 2)
  assert.equal(forwarded[0].clientForwardId, forwarded[1].clientForwardId)
  assert.deepEqual(forwarded[1].targetConversationIds, [second])
})
test("不转发跨窗消息或已失权目标；未知结果不自动重放", async () => {
  const { rows, commands, forwarded, client, rooms } = fixture()
  const plan = {
    messageIds: [rows[0].id],
    targetConversationIds: [first],
    mode: "separate" as const,
  }
  await assert.rejects(
    commands.forward({ ...target, plan: { ...plan, messageIds: [randomUUID()] } }),
  )
  rooms.delete(first)
  await assert.rejects(commands.forward({ ...target, plan }))
  assert.equal(forwarded.length, 0)
  let attempts = 0
  client.messages.forward = async () => {
    attempts++
    throw { outcome: "unknown" }
  }
  await assert.rejects(
    commands.forward({ ...target, plan: { ...plan, targetConversationIds: [second] } }),
    { code: "unconfirmed" },
  )
  assert.equal(attempts, 1)
})
test("撤回后只能使用本次授权回执恢复本人原文一次，不能恢复其他人的原文", async () => {
  const { rows, commands, restored, update } = fixture()
  const messageId = rows[0].id
  const input = { ...target, messageId, snapshotId: "draft" }
  assert.ok((await commands.revoke(input)).editable)
  await assert.rejects(commands.reedit(input))
  rows[1].sender.id = randomUUID()
  update([{ ...rows[0], revoked: true }, rows[1]])
  await commands.reedit(input)
  assert.deepEqual(restored, [
    { text: "恢复原文", mentions: [], replyTarget: null, markdown: true },
  ])
  await assert.rejects(commands.reedit(input))
  await assert.rejects(commands.revoke({ ...input, messageId: rows[1].id }))
})
test("富消息等待草稿落盘时失权不得提交，重复点击只允许一笔在途", async () => {
  const { editor, commands, room, sent } = fixture()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  editor.sendOther = async (_, dispatch) => {
    await gate
    return dispatch()
  }
  const request = {
    ...target,
    snapshotId: "draft",
    body: { type: "entity_card" as const, entityType: "user" as const, entityId: userId },
  }
  const submit = commands.rich(request)
  await assert.rejects(commands.rich(request), { code: "busy" })
  room.canSend = false
  release()
  await assert.rejects(submit, { code: "invalid_action" })
  assert.deepEqual(sent, [])
})
test("拒绝伪造名片和投票选项，话题参与需在异步权限复核后再提交", async () => {
  const { commands, room, client, sent, rows, update } = fixture()
  await assert.rejects(
    commands.rich({
      ...target,
      snapshotId: "draft",
      body: { type: "entity_card", entityType: "task", entityId: "unknown" },
    }),
  )
  assert.equal(sent.length, 0)
  const [row] = rows
  update([
    {
      ...row,
      parsedBody: {
        type: "choice",
        content: "主题",
        contentType: "text",
        selection: "single",
        options: [
          { id: "a", label: "甲" },
          { id: "b", label: "乙" },
        ],
      },
      choice: { my_option_ids: [], options: [], response_count: 0 },
    },
  ])
  for (const optionIds of [["a", "b"], ["missing"], []])
    await assert.rejects(commands.vote({ ...target, messageId: row.id, optionIds }), {
      code: "invalid_action",
    })
  room.kind = "topic"
  room.parentId = first
  client.topics.get = async () =>
    ({
      conversation: { id: cid, topic: { archived: false, participating: false } },
      parentConversation: { id: first },
      canParticipate: false,
    }) as never
  await assert.rejects(commands.topic({ ...target, action: "participate" }), { code: "forbidden" })
})
