import { withDraftEditors } from "./draft-editor-fixture.ts"
import { previewCases } from "../../shared/tests/conversation-preview-cases.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import type { ConversationSnapshot } from "../src/adapters/sdk/contracts.ts"
import { sdkAvatarServer } from "../src/adapters/sdk/target.ts"
import { draftPreview, watchDraftPreviews, withDraftPreviews } from "../src/features/messages/draft-previews.ts"
import { createTextSession } from "../src/features/conversation/composer/text-session.ts"
import {
  observeActiveCard,
  sdkConversationCard,
  sdkConversationItems,
} from "../src/features/messages/sdk-conversation-model.ts"
import { openDirectoryChat } from "../src/features/contacts/directory/directory-actions.ts"
import {
  archiveTopic,
  createTopic,
  participateTopic,
  readTopic,
  topicSource,
} from "../src/features/conversation/topic/topic-actions.ts"

test("查看和创建话题不替用户参与；显式参与前复核父会话、来源和归档状态", async () => {
  const parent = row("p", { type: "group" })
  const topic = row("t", {
    type: "topic",
    parentId: "p",
    source_message_id: "m",
    source_message_seq: 7,
    canSend: true,
    participating: false,
    archived: false,
  })
  const writes: string[] = []
  const api = {
    conversations: {
      async get(id: string) {
        return id === "p" ? parent : topic
      },
    },
    topics: {
      async create() {
        writes.push("create")
        return { conversation: { id: "t" } }
      },
      async get() {
        return {
          canArchive: !topic.archived,
          canParticipate: true,
          conversation: {
            id: "t",
            can_send: true,
            topic: {
              archived: !!topic.archived,
              participating: !!topic.participating,
              parent_conversation_id: "p",
              source_message_id: "m",
            },
          },
        }
      },
      async participate() {
        writes.push("participate")
        topic.participating = true
      },
    },
  }
  const card = await readTopic(api, "p", "m", "t")
  let archived = 0
  const archive = {
    ...api.topics,
    async archive(id: string) {
      archived++
      return { conversation: { id, topic: { archived: true } } }
    },
  }
  await assert.rejects(
    archiveTopic(
      {
        ...archive,
        async get() {
          return { ...(await archive.get()), canArchive: false }
        },
      },
      card,
      () => true,
    ),
    /archive_denied/,
  )
  assert.equal(await archiveTopic(archive, card, () => false), false)
  assert.equal(await archiveTopic(archive, card, () => true), true)
  assert.equal(archived, 1)
  assert.equal(card.topic?.participating, false)
  await assert.rejects(readTopic(api, "wrong", "m", "t"), /invalid_topic/)
  await assert.rejects(readTopic(api, "p", "wrong", "t"), /invalid_topic/)
  const raw = {
    id: "m",
    conversation_id: "p",
    seq: 7,
    created_at: "2026-12-01T00:00:00Z",
    sender: { id: "u", type: "user" },
    body: { type: "text", content: "原消息" },
  }
  assert.equal(topicSource(raw, card.topic)?.virtualType, "topic_source")
  assert.equal(topicSource({ ...raw, conversation_id: "other" }, card.topic), undefined)
  assert.equal(topicSource({ ...raw, revoked_at: "now" }, card.topic), undefined)
  assert.equal((await createTopic(api, "p", "m", () => true))?.id, "t")
  topic.archived = true
  await assert.rejects(
    participateTopic(api, card, () => true),
    /invalid_topic/,
  )
  topic.archived = false
  let active = true
  const pending = participateTopic(api, card, () => active)
  active = false
  await pending
  assert.deepEqual(writes, ["create"])
  assert.equal((await participateTopic(api, card, () => true))?.topic?.participating, true)
  await participateTopic(api, card, () => true)
  assert.deepEqual(writes, ["create", "participate"])
})

test("发起私聊按服务端会话 ID 读回，不能把联系人 ID 当会话 ID，页面关闭后不再导航", async () => {
  const contact = {
    type: "user" as const,
    id: "peer",
    name: "成员",
    nickname: "",
    avatar: "",
    displayName: "成员",
    email: "",
    phone: "",
  }
  const calls: unknown[] = []
  const api = {
    async create(input: unknown) {
      calls.push(input)
      return { id: "direct-room", syncPending: true }
    },
    async get(id: string, options?: unknown) {
      calls.push([id, options])
      return row(id)
    },
    async restore() {
      assert.fail()
    },
  }
  const opened = await openDirectoryChat(api, "me", contact, () => true)
  assert.equal(opened?.id, "direct-room")
  assert.deepEqual(calls, [{ type: "direct", userId: "peer" }, ["direct-room", { refresh: true }]])
  await assert.rejects(
    openDirectoryChat(api, "peer", contact, () => true),
    /self/,
  )
  let active = true
  const pending = openDirectoryChat(api, "me", contact, () => active)
  active = false
  assert.equal(await pending, null)
  assert.equal(calls.length, 3)
})

test("建群去除本人及重复联系人，远端成功但本地查询失败不重放；已隐藏群只恢复原会话", async () => {
  const calls: unknown[] = []
  const api = {
    async create(input: unknown) {
      calls.push(input)
      return { id: "created", syncPending: true }
    },
    async get(id: string) {
      return id === "created" ? null : row(id, { type: "group", hidden: calls.length === 1 })
    },
    async restore(id: string) {
      calls.push(id)
    },
  }
  await assert.rejects(
    openDirectoryChat(api, "me", { type: "create", userIds: ["me", "A", "a"] }, () => true),
    /group_created/,
  )
  assert.deepEqual(calls, [{ type: "group", name: "新建群聊", memberIds: ["a"], appIds: [] }])
  const group = {
    type: "group" as const,
    joined: true,
    id: "g",
    avatar: "",
    displayName: "群聊",
    memberCount: 2,
    visibility: "private" as const,
  }
  assert.equal((await openDirectoryChat(api, "me", group, () => true))?.id, "g")
  assert.equal(calls[1], "g")
  await assert.rejects(
    openDirectoryChat(api, "me", { ...group, joined: false }, () => true),
    /not_joined/,
  )
  assert.equal(calls.length, 2)
})

const now = new Date("2026-12-18T09:00:00Z")
test("列表之外的活动话题仍接收归档；旧响应不能重开已撤权的详情", async () => {
  const first = Promise.withResolvers<ConversationSnapshot>()
  let emit!: (event: { name: string; data: unknown }) => void
  let calls = 0
  const parent = row("p", { type: "group", canSend: true })
  const topic = row("t", { type: "topic", parentId: "p", participating: true, canSend: true })
  const seen: (boolean | null)[] = []
  const off = observeActiveCard(
    {
      subscribe(fn) {
        emit = fn
        return () => {}
      },
      conversations: {
        async get(id) {
          if (id === "p") return parent
          return ++calls === 1 ? first.promise : { ...topic, archived: true }
        },
      },
    },
    "t",
    "p",
    (c) => seen.push(c?.canSend ?? null),
  )
  emit({ name: "conversations.changed", data: { ids: ["t"] } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(seen, [false])
  emit({ name: "conversations.changed", data: { removed: ["p"] } })
  first.resolve(topic)
  await new Promise((resolve) => setImmediate(resolve))
  off()
  assert.deepEqual(seen, [false, null])
})
test("网络失败不等同于失权：重连可恢复，撤权后不再读取，也不能发布旧消息", async () => {
  let emit!: (event: { name: string; data?: unknown }) => void
  let calls = 0
  const seen: string[] = []
  const stop = observeActiveCard(
    {
      subscribe(fn) {
        emit = fn
        return () => {}
      },
      conversations: {
        async get(id) {
          if (++calls === 1) throw { code: "network" }
          if (calls === 3) throw { code: "forbidden" }
          return row(id)
        },
      },
    },
    "room",
    undefined,
    (card, issue) => seen.push(card?.id ?? issue ?? "不可用"),
  )
  await new Promise((resolve) => setImmediate(resolve))
  for (let i = 0; i < 3; i++) {
    emit({ name: "connection.changed", data: "ready" })
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.deepEqual(seen, ["network", "room", "不可用"])
  assert.equal(calls, 3)
  stop()
})

test("路由中的话题在父群撤权后立即收回，不接受迟到事件", async () => {
  for (const name of ["members.revoked", "group.changed"]) {
    let emit!: (event: { name: string; data?: unknown }) => void
    const seen: unknown[] = []
    const stop = observeActiveCard(
      {
        subscribe(fn) {
          emit = fn
          return () => {}
        },
        conversations: {
          async get(id) {
            return row(id)
          },
        },
      },
      "t",
      "p",
      (card) => seen.push(card),
    )
    emit({ name, data: { groupId: "other", left: true } })
    assert.equal(seen.length, 0)
    emit({ name, data: { groupId: "p", left: true } })
    emit({ name: "connection.changed", data: "ready" })
    await new Promise((resolve) => setImmediate(resolve))
    stop()
    assert.deepEqual(seen, [null])
  }
})

function row(id: string, fields: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    id,
    type: "direct",
    name: id,
    hidden: false,
    pinned: false,
    muted: false,
    mentioned: false,
    unreadCount: 0,
    lastMessageSeq: 0,
    lastReadSeq: 0,
    createdAt: now.getTime(),
    parentId: null,
    isBuiltinAssistant: false,
    ...fields,
  }
}
const last = {
  id: "last",
  type: "text",
  summary: "测试摘要",
  senderId: "alice",
  senderName: "甲",
  createdAt: now.getTime(),
  revoked: false,
}

test("三端共享样例：移动端会话快照、选中状态和草稿覆盖", () => {
  for (const sample of previewCases) {
    const id = "conversation"
    const selected = sample.selected ? id : undefined
    const item = row(id, {
      ...sample.row,
      lastMessageAt: now.getTime(),
      ...(sample.row.type === "topic" && { parentId: "direct", participating: true }),
    })
    const items = sdkConversationItems([row("direct"), item], "me", now, selected)
    const drafts = new Map([[id, sample.draft ?? ""]])
    const displayed = withDraftPreviews(items, drafts, selected).find(
      (entry) => entry.conversation.id === id,
    )!
    assert.equal(displayed.description, sample.text)
    assert.equal(displayed.unreadAlertLabel, sample.label ?? null)
  }
})

test("SDK 资料和末条摘要直接驱动会话行，保留未读、免打扰和置顶顺序", () => {
  const direct = row("peer", {
    entityProfile: { id: "u", type: "user", nickname: "昵称", name: "甲", avatar: "/a.webp" },
    lastMessage: last,
    lastMessageSeq: 1,
  })
  const group = row("group", {
    type: "group",
    pinned: true,
    lastMessage: last,
    lastMessageSeq: 8,
    lastReadSeq: 5,
    unreadCount: 3,
    muted: true,
    mentioned: true,
    last_mentioned_seq: 7,
  })
  const items = sdkConversationItems([direct, group, row("hidden", { hidden: true })], "alice", now)
  assert.deepEqual(
    items.map((i) => i.conversation.id),
    ["group", "peer"],
  )
  assert.equal(items[0].pinnedBackground, true)
  assert.equal(items[0].description, "测试摘要")
  assert.equal(items[0].unreadAlertLabel, "[有人 @ 我]")
  assert.equal(items[0].conversation.unreadCount, 3)
  assert.equal(items[0].conversation.notificationMuted, true)
  assert.equal(items[1].conversation.name, "昵称")
  assert.equal(items[1].conversation.avatar, "/a.webp")
  assert.equal(items[1].description, "测试摘要")
  assert.ok(items[1].lastMessageTime)
})

test("会话按标准时间、提及、投票、话题和本地有效已读显示，不误用已确认值", () => {
  const card = sdkConversationCard(row("topic", {
    type: "topic", topicName: "新名称", lastReadSeq: 6, confirmedReadSeq: 3,
    lastMentionedSeq: 7, lastChoiceSeq: 8, lastMessageAt: 1000,
    last_mentioned_seq: 1, last_choice_seq: 1, last_message_at: "旧时间",
  }))
  assert.equal(card.name, "新名称")
  assert.equal(card.lastReadSeq, 6)
  assert.equal(card.lastMessageAt, new Date(1000).toISOString())
  assert.equal(card.lastMentionedSeq, 7)
  assert.equal(card.lastChoiceSeq, 8)
})

test("在线表情摘要保留名称，没有名称时回退为表情，撤回不泄露旧名称", () => {
  const description = (summary: string, revoked = false) => sdkConversationItems([
    row("peer", { lastMessage: { ...last, type: "sticker", summary, revoked }, lastMessageSeq: 1 }),
  ], "me", now)[0].description
  assert.equal(description("[表情] 庆祝"), "[表情] 庆祝")
  assert.equal(description(""), "[表情]")
  assert.equal(description("[表情] 庆祝", true), "该消息已被撤回")
})

test("草稿覆盖群聊署名和未读提示，不改动排序、时间、真实摘要和未读数，清空后恢复", () => {
  const rows = [
    row("group", { type: "group", pinned: true, lastMessage: last, mentioned: true, unreadCount: 2 }),
    row("peer", { lastMessage: last, last_choice_seq: 3 }),
  ]
  const items = sdkConversationItems(rows, "bob", now)
  const drafts = new Map([["group", draftPreview({ text: "  @小林\n  明天见  " })], ["peer", "草稿内容"]])
  const displayed = withDraftPreviews(items, drafts)
  assert.deepEqual(displayed.map((item) => item.unreadAlertLabel), ["[草稿]", "[草稿]"])
  assert.equal(displayed[0].description, "@小林 明天见")
  assert.equal(displayed[0].conversation.unreadCount, 2)
  assert.equal(displayed[0].conversation.lastMessageSummary, "测试摘要")
  assert.deepEqual(displayed.map((item) => item.conversation.id), ["group", "peer"])
  assert.deepEqual(displayed.map((item) => item.lastMessageTime), items.map((item) => item.lastMessageTime))
  drafts.clear()
  const restored = withDraftPreviews(items, drafts)
  assert.equal(restored[0].description, "甲：测试摘要")
  assert.deepEqual(restored.map((item) => item.unreadAlertLabel), ["[有人 @ 我]", "[选择]"])
})

test("空白和待核对的文字不标草稿，保留附件发送前的文字，提及和长文本按单行显示", () => {
  assert.equal(draftPreview(null), "")
  assert.equal(draftPreview({ text: " \n \t" }), "")
  assert.equal(draftPreview({ text: "待核对", review: "text" }), "")
  assert.equal(draftPreview({ text: "保留", review: "media" }), "保留")
  const id = "550e8400-e29b-41d4-a716-446655440000"
  assert.equal(draftPreview({
    text: "{(@user/" + id + ")} {(@user/all)}",
    mentions: [{ targetType: "user", id, label: "小林" }],
  }), "@小林 @所有人")
  assert.equal(draftPreview({ text: "字".repeat(99) + "𠮷多" }), "字".repeat(99) + "𠮷…")
})

test("冷启动读取已存草稿，离开会话后更新，受理或手动清空后恢复原摘要", async () => {
  const stored = new Map<string, Record<string, unknown>>([["room", { text: "上次的草稿" }]])
  let changed = (_id: string) => {}
  const client = {
    subscribe(notify: Parameters<Parameters<typeof watchDraftPreviews>[0]["subscribe"]>[0]) {
      changed = (conversationId) => notify({ name: "draft.changed", data: { conversationId } })
      return () => { changed = () => {} }
    },
    drafts: {
      async list() { return Object.fromEntries(stored) },
      async get(id: string) { return stored.get(id) ?? null },
      async save(id: string, draft: Record<string, unknown>) { stored.set(id, draft); changed(id) },
      async saveVersion(id: string, draft: Record<string, unknown>) {
        await this.save(id, draft)
        return { revision: 1 }
      },
      async clear(id: string) { stored.delete(id); changed(id) },
    },
    messages: { async send(input: { conversationId: string; consumeDraft?: { revision: number } }) {
      assert.equal(input.consumeDraft?.revision, 1)
      stored.delete(input.conversationId)
      changed(input.conversationId)
      return { localId: 1, draftConsumed: true }
    } },
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  let preview: string | undefined
  withDraftEditors(client)
  const stop = watchDraftPreviews(client, (values) => { preview = values.get("room") })
  await tick()
  assert.equal(preview, "上次的草稿")
  const first = createTextSession(client, "room", () => {})
  await first.ready
  first.edit("新草稿")
  await first.close()
  await tick()
  assert.equal(preview, "新草稿")
  const second = createTextSession(client, "room", () => {})
  await second.ready
  await second.send()
  await tick()
  assert.equal(preview, undefined)
  second.edit("打算删除的草稿")
  await second.flush()
  await tick()
  assert.equal(preview, "打算删除的草稿")
  second.edit("")
  await second.close()
  await tick()
  assert.equal(preview, undefined)
  stop()
})

test("清空事件优先于迟到的初始列表和旧草稿，退订后不发布上个账号的内容", async () => {
  const initial = Promise.withResolvers<Record<string, { text: string }>>()
  const reads: ReturnType<typeof Promise.withResolvers<{ text: string } | null>>[] = []
  let changed: () => void
  let previews: ReadonlyMap<string, string> = new Map()
  const stop = watchDraftPreviews({
    subscribe(notify) {
      changed = () => notify({ name: "draft.changed", data: { conversationId: "room" } })
      return () => {}
    },
    drafts: {
      list: () => initial.promise,
      get() {
        const read = Promise.withResolvers<{ text: string } | null>()
        reads.push(read)
        return read.promise
      },
    },
  }, (values) => { previews = values })
  changed!()
  changed!()
  reads[1].resolve(null)
  reads[0].resolve({ text: "旧编辑" })
  initial.resolve({ room: { text: "上一次缓存" }, other: { text: "其他会话" } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([...previews], [["other", "其他会话"]])
  changed!()
  stop()
  reads[2].resolve({ text: "上一账号" })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(previews.has("room"), false)
})

test("话题跟随父会话，排除归档和孤立话题，撤回不暴露旧摘要", () => {
  const group = row("g", { type: "group", pinned: true, avatar: "/group.webp" })
  const topic = row("topic", {
    type: "topic",
    parentId: "g",
    participating: true,
    lastMessageSeq: 1,
    lastMessage: { ...last, revoked: true },
  })
  const items = sdkConversationItems(
    [
      topic,
      group,
      { ...topic, id: "archived", archived: true },
      { ...topic, id: "orphan", parentId: "unknown" },
    ],
    "bob",
    now,
  )
  assert.equal(items.length, 2)
  assert.equal(items[1].nested, true)
  assert.equal(items[1].pinnedBackground, true)
  assert.equal(items[1].conversation.avatar, "/group.webp")
  assert.equal(items[1].description, "该消息已被撤回")
  assert.equal(items[1].conversation.lastMessageSender, null)
  assert.equal(items[0].description, "暂无消息")
})

test("公共头像缓存按原生账号键隔离，不回退到可变的服务器选择", () => {
  const account = {
    serverId: "sdk-debug:one",
    serverUrl: "https://example.test",
    userId: "a",
    key: "a".repeat(64),
  }
  const first = sdkAvatarServer(account)
  assert.equal(first.url, account.serverUrl)
  assert.notEqual(first.id, sdkAvatarServer({ ...account, userId: "b", key: "b".repeat(64) }).id)
  assert.throws(() => sdkAvatarServer({ ...account, serverUrl: "http://example.test" }))
})
