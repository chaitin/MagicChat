import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { accountFailure } from "../src/main/sdk/owner.ts"
import { conversationTools } from "../src/main/sdk/conversation-tools.ts"
import { needsChatImageConversion, prepareSticker } from "../../shared/sticker-image-processing.ts"
import type { WriteSource, createChatWriter } from "../src/main/sdk/chat-writer.ts"
import type { ReadRoom, ReadQuery } from "../src/shared/sdk-chat.ts"
import type { LiveStatus } from "../src/shared/sdk-tools.ts"

const target = { targetId: "account", viewId: "main", conversationId: "chat", requestId: "one" }
function fixture() {
  let focused = true
  const changes: LiveStatus[] = [],
    actions: string[] = []
  let presence!: (state: LiveStatus) => void, typing!: (state: { status: string } | null) => void
  const client = {
    presence: {
      watch(_kind: string, _id: string, fn: typeof presence) {
        presence = fn
        return () => actions.push("关闭在线")
      },
    },
    typing: {
      watch(_id: string, fn: typeof typing) {
        typing = fn
        return () => actions.push("关闭输入")
      },
      async start() {
        actions.push("开始")
      },
      async stop() {
        actions.push("结束")
      },
    },
    conversations: {
      async pin() {
        actions.push("置顶")
      },
      async restore() {
        actions.push("恢复")
      },
      async list() {
        return [{ id: "hidden", hidden: true, name: "已隐藏" }]
      },
      async get(id: string) {
        return { id, hidden: true }
      },
    },
    messages: {
      async listCloudAttachments() {
        return {
          items: [
            { message_id: "visible", seq: 5, name: "可见", file_id: "private" },
            { message_id: "history", seq: 1, name: "不可见" },
          ],
          nextCursor: "5",
        }
      },
    },
  } as unknown as WriteSource
  const card = {
    id: "chat",
    kind: "direct",
    canSend: true,
    canRead: true,
    floor: 3,
    entity: { type: "user", id: "peer" },
  } as ReadRoom
  const rooms = new Map([[card.id, card]])
  const tools = conversationTools(
    { client, focused: () => focused },
    () => rooms,
    () => true,
    (_query, status) => changes.push(status),
  )
  tools.start(
    { ...target, mode: "latest" } as ReadQuery,
    card,
    {} as ReturnType<typeof createChatWriter>,
  )
  return {
    tools,
    client,
    api: tools.commands,
    actions,
    changes,
    presence,
    typing,
    rooms,
    blur: () => {
      focused = false
    },
  }
}
test("输入状态仅前台续报，离页停止，旧会话的输入和在线回调不污染新页面", async () => {
  const { tools, api, changes, presence, typing, actions, blur } = fixture()
  presence({ online: true })
  typing({ status: "正在输入" })
  await api.typing({ ...target, active: true })
  await api.typing({ ...target, active: true })
  blur()
  await api.typing({ ...target, active: true })
  tools.clear()
  presence({ online: false })
  typing(null)
  assert.deepEqual(changes, [{ online: true }, { typing: "正在输入" }])
  assert.deepEqual(actions, ["开始", "结束", "关闭输入", "关闭在线"])
  await assert.rejects(api.typing({ ...target, active: true }))
  tools.close()
})
test("未签发的隐藏会话不能恢复；可见范围收缩后拒绝变更会话", async () => {
  const { api, actions, rooms } = fixture()
  const restore = { ...target, action: "restore" as const, conversationId: "hidden" }
  await assert.rejects(api.manage(restore))
  await api.hidden()
  await api.manage(restore)
  await assert.rejects(api.manage(restore))
  rooms.clear()
  await assert.rejects(api.manage({ ...target, action: "pin", enabled: true }))
  assert.deepEqual(actions, ["恢复"])
})
test("文件分页不跨历史起点、不交付下载标识，旧查询不能读取或修改表情", async () => {
  const { api } = fixture()
  const result = await api.history({ ...target, kind: "files" })
  assert.equal(result.nextCursor, "5")
  assert.deepEqual(
    result.items.map((row) => row.id),
    ["visible"],
  )
  assert.ok(!JSON.stringify(result).includes("private"))
  await assert.rejects(api.history({ ...target, requestId: "previous", kind: "files" }))
  await assert.rejects(api.stickerEdit({ ...target, id: "unknown", action: "remove" }))
  await assert.rejects(api.reactionUsers({ ...target, messageId: "other", text: "赞" }))
})

test("回应名单提供头像所需的身份和昵称，不传资料原文，消息移出窗口后拒绝旧结果", async () => {
  const { tools, client, api } = fixture()
  const messages = [{ id: "m", details: { reactions: [{ text: "赞" }] } }]
  tools.update({ messages } as Parameters<typeof tools.update>[0])
  client.messages.listReactionUsers = async () =>
    [
      { id: "user", name: "原名", profile: { nickname: "昵称", email: "不透传" } },
      { id: "app", type: "app", name: "应用" },
    ] as never
  const input = { ...target, messageId: "m", text: "赞" }
  assert.deepEqual(await api.reactionUsers(input), [
    { id: "user", type: "user", name: "昵称" },
    { id: "app", type: "app", name: "应用" },
  ])
  const stale = api.reactionUsers(input)
  tools.update({ messages: [], before: false, after: false, gap: false })
  await assert.rejects(stale)
})
test("回应名单只补查缺名的非联系人和应用，拒绝补查期间失效的名单", async () => {
  const { tools, client, api } = fixture()
  const input = { ...target, messageId: "m", text: "赞" }
  tools.update({ messages: [{ id: "m", details: { reactions: [{ text: "赞" }] } }] } as Parameters<
    typeof tools.update
  >[0])
  client.messages.listReactionUsers = async () =>
    [
      { id: "peer", type: "app", name: "成员" },
      { id: "peer", type: "user", name: "peer" },
      { id: "bot", type: "app", name: "值班机器人", profile: { name: "成员" } },
    ] as never
  const calls: string[][] = []
  client.contacts = {
    listGroupMembers: async () => [],
    async getUsers(ids) {
      calls.push(ids)
      return [
        { id: "peer", nickname: "小林", name: "用户", version: 1, email: "不透传", phone: "" },
      ]
    },
    async getApps(ids) {
      calls.push(ids)
      return [
        { id: "peer", name: "发布助手", version: 1, description: "不透传", creator_user_id: null },
      ]
    },
  }
  assert.deepEqual(await api.reactionUsers(input), [
    { id: "peer", type: "app", name: "发布助手" },
    { id: "peer", type: "user", name: "小林" },
    { id: "bot", type: "app", name: "值班机器人" },
  ])
  assert.deepEqual(calls, [["peer"], ["peer"]])
  client.contacts.getApps = async () => {
    tools.update({ messages: [], before: false, after: false, gap: false })
    return []
  }
  await assert.rejects(api.reactionUsers(input), { code: "conversation_unavailable" })
})
test("在线表情与收藏保留各自的分类，同一贴图可在两个分类展示，不交付外链", async () => {
  const { api, client } = fixture()
  const common = { id: "a", name: "赞", url: "不可交付的链接" }
  const list = {
    initialized: true,
    items: [common],
    builtinItems: [common, { ...common, id: "b" }],
  }
  client.stickers = {
    list: async () => list,
    refresh: async () => list,
  } as unknown as WriteSource["stickers"]
  assert.deepEqual(await api.stickerList({ ...target, refresh: true }), [
    { id: "a", name: "赞", personal: true, builtin: true },
    { id: "b", name: "赞", personal: false, builtin: true },
  ])
})
test("收藏当前消息表情无需先打开面板，未授权、撤回和旧会话的贴图不可收藏", async () => {
  const { api, client, tools } = fixture()
  const calls: string[] = []
  client.stickers = {
    async add(id: string) {
      calls.push(id)
      return { syncPending: false }
    },
  } as unknown as WriteSource["stickers"]
  const stickerId = "builtin:0002"
  const input = { ...target, id: stickerId, action: "add" as const }
  const page = (kind: string) =>
    tools.update({ messages: [{ kind, stickerId }] } as Parameters<typeof tools.update>[0])
  await assert.rejects(api.stickerEdit(input))
  page("summary")
  await assert.rejects(api.stickerEdit({ ...input, id: "unknown" }))
  await assert.rejects(api.stickerEdit({ ...input, requestId: "old" }))
  assert.deepEqual(await api.stickerEdit(input), { syncPending: false })
  page("revoked")
  await assert.rejects(api.stickerEdit(input))
  assert.deepEqual(calls, [stickerId])
  tools.close()
})

const gif = Uint8Array.from(
  Buffer.from(
    "R0lGODlhBAAEAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAABAAEAAAICQABCBxIsCCAgAAh+QQBDAABACwAAAAABAAEAIEAAP8AAAAAAAAAAAAICQABCBxIsCCAgAA7",
    "base64",
  ),
)

test("GIF 表情按文件内容识别，转换前检查尺寸，原件不能作为聊天图片或转换成品", async () => {
  const source = new Blob([gif], { type: "application/octet-stream" })
  let calls = 0
  const convert = async () => {
    calls++
    return source
  }
  const oversized = gif.slice()
  oversized.fill(255, 6, 10)
  await assert.rejects(prepareSticker(new Blob([oversized]), convert), /像素过大/)
  await assert.rejects(prepareSticker(source.slice(0, 6), convert), /GIF/)
  await assert.rejects(
    prepareSticker(new Blob(["不是图片"], { type: "image/gif" }), convert),
    /请选择/,
  )
  assert.equal(calls, 0)
  await assert.rejects(prepareSticker(source, convert), /WebP/)
  assert.equal(calls, 1)
  assert.throws(() => needsChatImageConversion(gif))
})

test("表情上传复核 WebP 尺寸与名称，临时文件按次清理，拒绝与丢回执分开处理", async () => {
  const { api, client, tools } = fixture()
  const bytes = Uint8Array.from(
    Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64"),
  )
  const input = { ...target, action: "upload" as const, name: " 收到 ", bytes: bytes.buffer }
  let code = ""
  const files: string[] = []
  client.stickers = {
    async upload({ source, name }: { source: string; name: string }) {
      files.push(source)
      assert.equal(name, "收到")
      assert.deepEqual(readFileSync(source), Buffer.from(bytes))
      if (code) throw { code, execution: "unknown", recovery: "reconcile" }
      return { syncPending: true }
    },
  } as unknown as WriteSource["stickers"]
  const large = bytes.slice()
  new DataView(large.buffer).setUint32(21, 512, true)
  for (const invalid of [
    { name: " " },
    { name: "九个字不能直接提交" },
    { bytes: large.buffer },
    { bytes: gif.buffer },
    { bytes: new ArrayBuffer(16) },
  ])
    await assert.rejects(api.stickerEdit({ ...input, ...invalid }))
  assert.equal(files.length, 0)
  assert.deepEqual(await api.stickerEdit(input), { syncPending: true })
  for (code of [
    "invalid_request",
    "request_too_large",
    "sticker_animation_too_large",
    "sticker_limit_reached",
    "network",
    "bad_response",
  ]) {
    await assert.rejects(api.stickerEdit(input), (error) => {
      const failure = accountFailure(error, true)
      assert.equal(failure.code, ["network", "bad_response"].includes(code) ? "unconfirmed" : code)
      return true
    })
  }
  assert.equal(files.length, 7)
  assert.ok(files.every((file) => !existsSync(file)))
  tools.close()
})

test("历史附件从 SDK 本地按文件名和游标读取，只交付已确认的可见文件和大小", async () => {
  const { api, client } = fixture()
  const file = {
    id: "file-message",
    conversationId: "chat",
    conversation_id: "chat",
    seq: 5,
    localId: 2,
    sendStatus: "sent",
    createdAt: 1000,
    parsedBody: { type: "file", name: "年报.pdf", sizeBytes: 2048, fileId: "private" },
  } as const
  client.messages.listAttachments = async (q) => {
    assert.deepEqual(q, {
      conversationId: "chat",
      type: "file",
      keyword: "年报",
      limit: 50,
      cursor: "123:4",
    })
    return {
      items: [
        file,
        { ...file, revoked: true },
        { ...file, seq: 2 },
        { ...file, conversation_id: "other" },
      ],
      nextCursor: "120:3",
    }
  }
  const result = await api.localAttachments({ ...target, keyword: " 年报 ", cursor: "123:4" })
  assert.deepEqual(result, {
    items: [
      {
        id: file.id,
        createdAt: new Date(1000).toISOString(),
        body: { name: "年报.pdf", sizeBytes: 2048 },
      },
    ],
    nextCursor: "120:3",
  })
  await assert.rejects(api.localAttachments({ ...target, keyword: "a".repeat(129) }))
  await assert.rejects(api.localAttachments({ ...target, requestId: "old" }))
})
test("历史话题按标题筛选后分页，包含已归档话题，点击目标是父会话原消息", async () => {
  const { api, client } = fixture()
  const row = {
    type: "topic",
    id: "old",
    parentId: "chat",
    source_message_id: "source",
    source_message_seq: 5,
    archived: true,
    topicName: "评审 QA",
    createdAt: 1000,
    history_visible_from_seq: 1,
    lastMessage: { seq: 1, summary: "收到", revoked: false },
  }
  client.conversations.list = async (query) => {
    assert.deepEqual(query, { parentId: "chat" })
    return [
      { ...row, id: "x", topicName: "其他" },
      { ...row, id: "y", source_message_seq: 2 },
      { ...row, id: "z", parentId: "other" },
      ...Array.from({ length: 51 }, (_, i) => ({ ...row, id: "t" + i })),
    ] as never
  }
  client.messages.get = async (id) => ({
    id,
    seq: 5,
    sendStatus: "sent",
    localId: 1,
    conversation_id: "chat",
    conversationId: "chat",
    sender: { type: "app", id: "author" },
    body: { content: "私密正文" },
  })
  const first = await api.localTopics({ ...target, keyword: "qa" })
  assert.equal(first.items.length, 50)
  assert.equal(first.nextCursor, "50")
  const more = await api.localTopics({ ...target, keyword: "qa", cursor: first.nextCursor! })
  assert.equal(more.nextCursor, null)
  assert.equal(more.items.length, 1)
  assert.deepEqual(more.items[0], {
    id: "t50",
    name: row.topicName,
    createdAt: new Date(1000).toISOString(),
    lastMessageSummary: "收到",
    avatarId: "peer",
    avatarType: "user",
    topic: { sourceMessageId: "source", sourceSender: { id: "author", type: "app" } },
  })
  await assert.rejects(api.localTopics({ ...target, cursor: "-1" }))
})
test("历史话题与附件丢弃离页、撤权和过期关键字查询的结果", async () => {
  const { api, client, tools, rooms } = fixture()
  client.messages.listAttachments = async () => ({ items: [], nextCursor: null })
  const stale = api.localAttachments({ ...target, keyword: "旧" })
  await api.localAttachments({ ...target, keyword: "新" })
  await assert.rejects(stale)
  const left = api.localTopics(target)
  tools.clear()
  await assert.rejects(left)
  rooms.clear()
  await assert.rejects(api.localTopics(target))
})
