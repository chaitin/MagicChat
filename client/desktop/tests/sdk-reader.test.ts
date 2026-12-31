import { test } from "node:test"
import assert from "node:assert/strict"
import { createChatReader } from "../src/main/sdk/chat-reader.ts"
import { previewCases } from "../../shared/tests/conversation-preview-cases.ts"
import { getConversationPreview } from "../src/renderer/features/chat/conversation-list-preview.ts"
import type { ReadUpdate } from "../src/shared/sdk-chat.ts"
import {
  conversationRow,
  displayMessage,
  mergeOutgoing,
  sidebarConversations,
} from "../src/renderer/features/chat/sdk-display-model.ts"
import { groupConversationList } from "../src/renderer/features/chat/conversation-list-order.ts"
import { randomUUID } from "node:crypto"

test("失败行归位，已确认行保留服务端顺序，同毫秒按本地编号插入", () => {
  const row = (seq: number, time: number) => ({
    seq,
    id: String(seq),
    time: new Date(time).toISOString(),
    localId: seq * 2,
    text: "重复",
    kind: "text" as const,
    mine: true,
    author: "我",
  })
  const confirmed = [row(1, 100), row(2, 300), row(3, 290)]
  const failure = (localId: number, time: number) => ({
    clientMessageId: String(localId),
    status: "failed" as const,
    time,
    localId,
    text: "重复",
  })
  const list = mergeOutgoing(confirmed, [failure(7, 320), failure(3, 300), failure(1, 50)])
  assert.deepEqual(
    list.map((r) => r.localId),
    [1, 2, 3, 4, 6, 7],
  )
  assert.deepEqual(
    confirmed.map((r) => r.seq),
    [1, 2, 3],
  )
})

test("队列存储故障有独立提示，不使聊天页失效或转发任意错误内容", () => {
  const { notify, events } = fixture()
  notify({ name: "outbox.failed", data: { code: "storage" } })
  const event = events.at(-1)
  assert.ok(event?.type === "queueError" && event.message.includes("空间"))
  notify({ name: "outbox.failed", data: { code: "/private", conversationId: "a" } })
  const next = events.at(-1)
  assert.ok(
    next?.type === "queueError" && next.conversationId === "a" && !next.message.includes("private"),
  )
})

type Client = Parameters<typeof createChatReader>[0]
type Room = Parameters<Parameters<Client["conversations"]["watch"]>[1]>[0][number]
type Page = Parameters<Parameters<Client["messages"]["watch"]>[1]>[0]
const scope = { targetId: "account", viewId: "window" }
const room = (id: string, parentId?: string, floor = 1) =>
  ({
    id,
    type: parentId ? "topic" : "group",
    name: id,
    parentId,
    history_visible_from_seq: floor,
    lastMessageSeq: 20,
    unreadCount: 3,
  }) as Room
function page(cid: string, seq = 2): Page {
  return {
    messages: [
      {
        id: "m" + seq,
        localId: seq,
        seq,
        conversationId: cid,
        conversation_id: cid,
        sendStatus: "sent",
        sender: { type: "user", id: "me" },
        parsedBody: { type: "text", content: "可见消息" },
      },
    ],
    sourceMessage: null,
    gap: false,
    hasMoreBefore: false,
    hasMoreAfter: false,
  }
}
function fixture() {
  const events: ReadUpdate[] = [],
    lists: Parameters<Client["conversations"]["watch"]>[1][] = [],
    pages: Parameters<Client["messages"]["watch"]>[1][] = []
  let notify!: Parameters<Client["subscribe"]>[0]
  let change!: Parameters<Client["state"]["subscribe"]>[0]
  const ready = {
    lifecycle: "active",
    online: true,
    connection: "ready",
    lastFullSync: null,
  } as const
  let live = true,
    stops = 0
  const client: Client = {
    state: {
      current: () => ready,
      subscribe(fn) {
        change = fn
        fn(ready)
        return () => {
          stops++
        }
      },
    },
    subscribe(fn) {
      notify = fn
      return () => {
        stops++
      }
    },
    conversations: {
      watch(_, fn) {
        lists.push(fn)
        return () => {
          stops++
        }
      },
    },
    messages: {
      async list({ conversationId }) {
        return page(conversationId)
      },
      watch(_, fn) {
        pages.push(fn)
        return () => {
          stops++
        }
      },
      async search() {
        return { items: page("a").messages, nextCursor: null }
      },
      async searchCloud() {
        return { items: [] }
      },
      async locate() {
        return { ...page("a"), targetIndex: 0 }
      },
    },
  }
  const reader = createChatReader(client, "me", () => live)
  reader.start(scope, (event) => events.push(event))
  lists[0]([
    room("a"),
    room("b"),
    room("topic", "a"),
    room("orphan", "missing"),
    { ...room("hidden"), hidden: true },
  ])
  return {
    reader,
    events,
    lists,
    pages,
    notify,
    ready,
    change,
    client,
    stopCount: () => stops,
    expire: () => {
      live = false
    },
  }
}
const latest = { ...scope, conversationId: "a", mode: "latest" as const, requestId: "first" }
test("页外引用使用服务端摘要，批量补齐原作者，保留定位 ID 且不透传原始字段", async () => {
  const { reader, client, pages, events } = fixture()
  const sender = randomUUID()
  const calls: string[] = []
  client.messages.get = async (target) => {
    calls.push(target)
    return null
  }
  client.contacts = {
    async getUsers(ids) {
      assert.deepEqual(ids, [sender])
      return [{ id: sender, version: 1, name: "李明", nickname: "小李", phone: "", email: "" }]
    },
    getApps: async () => [],
  }
  reader.select(latest)
  const sample = page("a", 50)
  assert.ok(sample.messages[0].sendStatus === "sent")
  const reply = {
    ...sample.messages[0],
    reply_to_message_id: "m1",
    reply_to: {
      id: "m1",
      seq: 1,
      sender: { type: "user", id: sender },
      summary: "原消息摘要",
      body: "不可透传",
    },
  }
  pages[0]({ ...sample, messages: [reply, { ...reply, id: "m51", seq: 51 }] })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ["m1"])
  const last = events.at(-1)!
  assert.ok(last.type === "page")
  assert.equal(last.page.messages.length, 2)
  for (const row of last.page.messages) {
    const preview = displayMessage(row, "a", "me").replyTo
    assert.equal(preview?.id, "m1")
    assert.equal(preview?.author, "小李")
    assert.equal(preview?.summary, "原消息摘要")
  }
  assert.doesNotMatch(JSON.stringify(events), /不可透传/)
  reader.close()
})

test("同页原文优先；页外旧记录只存引用 ID 时读取本机原文，撤回后不能恢复过期摘要", async () => {
  const { reader, client, pages, events } = fixture()
  const original = {
    ...page("a", 1).messages[0],
    parsedBody: { type: "text" as const, content: "真实内容" },
  }
  let revoked = false,
    reads = 0
  client.messages.get = async () => {
    reads++
    return { ...original, revoked }
  }
  reader.select(latest)
  const sample = page("a", 50)
  const reply = { ...sample.messages[0], replyToMessageId: "m1" }
  const stale = {
    ...reply,
    reply_to: { id: "m1", seq: 1, sender: { type: "user", id: "me" }, summary: "过期摘要" },
  }
  pages[0]({ ...sample, messages: [original, stale] })
  const same = events.at(-1)!
  assert.ok(same.type === "page")
  assert.equal(
    displayMessage(same.page.messages[1], "a", "me", same.page.messages[0]).replyTo?.summary,
    "真实内容",
  )
  assert.equal(reads, 0)
  pages[0]({ ...sample, messages: [reply] })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const before = events.at(-1)!
  assert.ok(before.type === "page")
  assert.deepEqual(displayMessage(before.page.messages[0], "a", "me").replyTo, {
    id: "m1",
    author: "我",
    summary: "真实内容",
  })
  revoked = true
  pages[0]({ ...sample, messages: [stale] })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const after = events.at(-1)!
  assert.ok(after.type === "page")
  assert.equal(displayMessage(after.page.messages[0], "a", "me").replyTo?.summary, "消息已撤回")
  assert.doesNotMatch(JSON.stringify(after), /过期摘要|真实内容/)
  reader.close()
})

test("页外引用校验历史起点、身份、会话和删除事件，不显示越界摘要", () => {
  const { reader, lists, pages, events, notify } = fixture()
  lists[0]([room("a", undefined, 5)])
  reader.select(latest)
  notify({ name: "messages.changed", data: { conversationId: "a", removedSeqs: [7] } })
  const sample = page("a", 50)
  const snapshot = {
    id: "m6",
    seq: 6,
    sender: { type: "app", id: "bot", name: "机器人" },
    summary: "不可见内容",
  }
  const first = sample.messages[0]
  assert.ok(first.sendStatus === "sent")
  const samples = [
    { ...snapshot, seq: 4 },
    { ...snapshot, id: "other" },
    { ...snapshot, conversation_id: "b" },
    { ...snapshot, seq: 7 },
    { ...snapshot, seq: 60 },
    { ...snapshot, revoked: true },
    { ...snapshot, summary: "[图片] 花园" },
  ]
  pages[0]({
    ...sample,
    messages: samples.map((reply_to, i) => ({
      ...first,
      id: "msg" + i,
      seq: 50 + i,
      reply_to_message_id: "m6",
      reply_to,
    })),
  })
  const last = events.at(-1)!
  assert.ok(last.type === "page")
  assert.doesNotMatch(JSON.stringify(last), /不可见内容/)
  const previews = last.page.messages.map((row) => displayMessage(row, "a", "me").replyTo)
  assert.deepEqual(
    previews.slice(0, 5).map((r) => r?.summary),
    Array(5).fill("原消息暂不可用"),
  )
  assert.equal(previews[5]?.summary, "消息已撤回")
  assert.equal(previews[6]?.author, "机器人")
  assert.equal(previews[6]?.summary, "[图片] 花园")
  reader.close()
})

test("切换会话后不回填迟到的页外引用", async () => {
  const { reader, client, pages, events } = fixture()
  let resolve!: (value: null) => void
  client.messages.get = () =>
    new Promise((done) => {
      resolve = done
    })
  reader.select(latest)
  const sample = page("a", 50)
  pages[0]({
    ...sample,
    messages: [
      {
        ...sample.messages[0],
        reply_to_message_id: "m1",
        reply_to: { id: "m1", seq: 1, sender: { type: "user", id: "me" }, summary: "旧会话摘要" },
      },
    ],
  })
  reader.select({ ...latest, conversationId: "b", requestId: "next" })
  pages[1](page("b"))
  const count = events.length
  resolve(null)
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(events.length, count)
  assert.doesNotMatch(JSON.stringify(events), /旧会话摘要/)
  reader.close()
})

test("非联系人和应用按类型补齐署名，跳过占位、撤回和冲突身份，同页只查一次", async () => {
  const { reader, client, pages, events } = fixture()
  const id = randomUUID()
  const requests: string[][] = []
  client.contacts = {
    async getUsers(ids) {
      requests.push(ids)
      return [{ id, version: 1, nickname: "小林", name: "林某", email: "不透传", phone: "" }]
    },
    async getApps(ids) {
      requests.push(ids)
      return [{ id, version: 1, name: "部署助手", description: "不透传", creator_user_id: null }]
    },
  }
  reader.select(latest)
  const sample = page("a")
  const message = (seq: number) => ({
    ...page("a", seq).messages[0],
    sender: { type: "app", id },
    senderName: "成员",
  })
  sample.messages = [
    message(1),
    message(2),
    { ...message(3), sender: { type: "user", id } },
    { ...message(4), sender: { type: "app", id: "bot", name: "工单助手" } },
    {
      ...message(5),
      sender: { type: "user", id: "other" },
      senderProfile: { nickname: "小夏", name: "夏某" },
    },
    { ...message(6), sender: { type: "app", id: "removed" }, revokedAt: 0 },
    { ...message(7), senderType: "user" },
  ]
  pages[0](sample)
  const initial = events.at(-1)!
  assert.ok(initial.type === "page")
  assert.equal(initial.page.messages[0].author, "应用")
  await new Promise<void>((resolve) => setImmediate(resolve))
  const update = events.at(-1)!
  assert.ok(update.type === "page")
  assert.deepEqual(
    update.page.messages.slice(0, 5).map((m) => m.author),
    ["部署助手", "部署助手", "小林", "工单助手", "小夏"],
  )
  assert.ok(!JSON.stringify(update).includes("不透传"))
  pages[0](sample)
  assert.deepEqual(requests, [[id], [id]])
  reader.close()
})

test("应用会话缺少资料时复用会话名称，群聊补查失败不使用群名", async () => {
  const { reader, client, pages, lists, events } = fixture()
  const sample = page("a")
  sample.messages[0] = { ...sample.messages[0], sender: { type: "app", id: randomUUID() } }
  let requests = 0
  client.contacts = {
    getUsers: async () => [],
    async getApps() {
      requests++
      throw Error("离线")
    },
  }
  lists[0]([{ ...room("a"), type: "app", name: "排班助手" }, room("b")])
  reader.select(latest)
  pages[0](sample)
  const direct = events.at(-1)!
  assert.ok(direct.type === "page")
  assert.equal(direct.page.messages[0].author, "排班助手")
  assert.equal(requests, 0)
  reader.select({ ...latest, conversationId: "b", requestId: "group" })
  pages[1]({
    ...sample,
    messages: [{ ...sample.messages[0], conversationId: "b", conversation_id: "b" }],
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const group = events.at(-1)!
  assert.ok(group.type === "page")
  assert.equal(group.page.messages[0].author, "应用")
  assert.equal(requests, 1)
  reader.close()
})

test("发送人名称补查迟到时不得回填已撤回消息或失效会话", async () => {
  const { reader, client, pages, events, lists } = fixture()
  const id = randomUUID()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const signals: AbortSignal[] = []
  client.contacts = {
    getUsers: async () => [],
    async getApps(_, options) {
      signals.push(options!.signal!)
      await gate
      return [{ id, version: 1, name: "迟到名称", description: "", creator_user_id: null }]
    },
  }
  reader.select(latest)
  const sample = page("a")
  sample.messages[0] = { ...sample.messages[0], sender: { type: "app", id } }
  pages[0](sample)
  pages[0]({ ...sample, messages: [{ ...sample.messages[0], revokedAt: 0 }] })
  reader.select({ ...latest, requestId: "next" })
  pages[1](sample)
  lists[0]([])
  const count = events.length
  release()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(
    signals.map((signal) => signal.aborted),
    [true, true],
  )
  assert.equal(events.length, count)
  reader.close()
})

test("实时回显短暂缺口不闪提示，持续缺口仅补拉一次，失败才开放重试", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { reader, client, pages, events } = fixture()
  const last = () => {
    const current = events.at(-1)!
    assert.ok(current.type === "page")
    return current.page
  }
  let requests = 0
  client.messages.list = async (q) => {
    requests++
    assert.deepEqual(q, { conversationId: "a", limit: 40, refresh: true })
    if (requests === 1) throw Error("offline")
    return page("a", 6)
  }
  reader.select(latest)
  const gap = { ...page("a", 5), gap: true }
  pages[0](gap)
  assert.ok(last().gap && last().checkingGap)
  t.mock.timers.tick(100)
  pages[0](page("a", 5))
  t.mock.timers.tick(2000)
  assert.equal(requests, 0)
  assert.equal(last().gap, false)
  pages[0](gap)
  t.mock.timers.tick(500)
  pages[0](gap)
  t.mock.timers.tick(300)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(requests, 1)
  assert.ok(last().gap && !last().checkingGap)
  pages[0](gap)
  t.mock.timers.tick(2000)
  assert.equal(requests, 1)
  pages[0](page("a", 5))
  pages[0](gap)
  t.mock.timers.tick(800)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(requests, 2)
  assert.equal(last().gap, false)
  assert.equal(last().messages[0].seq, 6)
  reader.close()
})

test("离线缺口不空等，切换会话后取消后台补拉并丢弃迟到结果", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { reader, client, pages, events, ready } = fixture()
  let finish!: (value: Page) => void
  let signal: AbortSignal | undefined
  client.messages.list = (_, options) => {
    signal = options?.signal
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  reader.select(latest)
  let online = false
  client.state = { ...client.state, current: () => ({ ...ready, online }) }
  const gap = { ...page("a"), gap: true }
  pages[0](gap)
  const event = events.at(-1)!
  assert.ok(event.type === "page" && event.page.gap && !event.page.checkingGap)
  online = true
  pages[0](gap)
  t.mock.timers.tick(800)
  reader.select({ ...latest, conversationId: "b", requestId: "other" })
  pages[1](page("b"))
  assert.equal(signal?.aborted, true)
  const count = events.length
  finish(page("a", 3))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(events.length, count)
  reader.close()
})

test("原位翻页保留旧消息直到重叠窗口就绪，切换后旧订阅失效且可平滑返回最新", async () => {
  const { reader, client, pages, events, stopCount } = fixture()
  const queries: Parameters<Client["messages"]["watch"]>[0][] = []
  const watch = client.messages.watch
  client.messages.watch = (q, fn, fail) => {
    queries.push(q)
    return watch(q, fn, fail)
  }
  function range(start: number, end: number) {
    return {
      ...page("a"),
      hasMoreBefore: start > 1,
      hasMoreAfter: end < 140,
      messages: Array.from({ length: end - start + 1 }, (_, i) => page("a", start + i).messages[0]),
    }
  }
  reader.select(latest)
  pages[0](range(101, 140))
  const count = events.length
  const older = reader.move({ ...latest, direction: "before" })
  assert.throws(() => reader.move({ ...latest, direction: "before" }))
  assert.equal(stopCount(), 0)
  pages[1]({ ...range(101, 140), gap: true })
  assert.equal(events.length, count)
  pages[1](range(61, 140))
  await older
  assert.equal(stopCount(), 1)
  assert.equal(reader.foreground(), undefined)
  pages[0](range(101, 140))
  assert.equal(events.length, count + 1)
  const result = events.at(-1)!
  assert.ok(result.type === "page" && result.range?.mode === "before")
  assert.equal(result.requestId, latest.requestId)
  assert.equal(result.page.messages.length, 80)
  const more = reader.move({ ...latest, direction: "before" })
  pages[2](range(21, 100))
  await more
  const down = reader.move({ ...latest, direction: "after" })
  pages[3](range(61, 140))
  await down
  const back = reader.move({ ...latest, direction: "latest" })
  pages[4](range(61, 140))
  await back
  assert.equal(reader.foreground(), "a")
  assert.deepEqual(queries.slice(1), [
    { conversationId: "a", limit: 80, beforeSeq: 141 },
    { conversationId: "a", limit: 80, beforeSeq: 101 },
    { conversationId: "a", limit: 80, afterSeq: 60 },
    { conversationId: "a", limit: 80 },
  ])
  reader.close()
})
test("返回最新抢占未完成的翻页，撤权后不得交付旧窗口", async () => {
  const { reader, pages, events, lists } = fixture()
  reader.select(latest)
  pages[0]({ ...page("a", 10), hasMoreBefore: true })
  const first = reader.move({ ...latest, direction: "before" })
  const back = reader.move({ ...latest, direction: "latest" })
  await assert.rejects(first)
  pages[2](page("a", 11))
  await back
  const pending = reader.move({ ...latest, direction: "before" })
  lists[0]([room("a", undefined, 12)])
  await assert.rejects(pending)
  const count = events.length
  pages[1](page("a", 7))
  pages[3](page("a", 8))
  assert.equal(events.length, count)
  reader.close()
})
function topicFixture(drafts?: Client["drafts"]) {
  const { client, reader: old, lists, pages, events } = fixture()
  old.close()
  client.drafts = drafts
  events.length = 0
  const id = randomUUID()
  const parent = { ...room("a"), pinned: true, canSend: true }
  const topic = {
    ...room(id, "a"),
    source_message_id: "m2",
    source_message_seq: 2,
    topicName: "新话题",
    lastMessageSeq: 0,
    participating: true,
    canSend: true,
    archived: false,
  }
  const get = async () => topic
  const create = async () => ({
    conversation: {
      id,
      type: "topic",
      topic: {
        parent_conversation_id: "a",
        source_message_id: "m2",
        source_message_seq: 2,
        archived: false,
      },
    },
  })
  const access = {
    focused: () => true,
    client: {
      drafts: {
        bind: () => ({ ready: Promise.resolve(), watch: () => () => {}, close: async () => {} }),
      },
      conversations: { get },
      messages: {},
      topics: { create },
    },
  } as unknown as NonNullable<Parameters<typeof createChatReader>[3]>
  const reader = createChatReader(client, "me", () => true, access)
  let notify!: Parameters<Client["subscribe"]>[0]
  client.subscribe = (fn) => {
    notify = fn
    return () => {}
  }
  reader.start(scope, (e) => events.push(e))
  const list = (...rows: Room[]) => lists.at(-1)!([parent, room("b"), ...rows])
  list()
  reader.select(latest)
  const send = (raw?: unknown) => {
    const sample = page("a")
    sample.messages[0].topic = raw
    pages[0](sample)
  }
  const message = () => events.filter((e) => e.type === "page").at(-1)!.page.messages[0]
  const rooms = () => events.filter((e) => e.type === "rooms").at(-1)!.rooms
  send()
  return {
    reader,
    client,
    access,
    topic,
    parent,
    list,
    send,
    message,
    rooms,
    pages,
    notify,
    events,
  }
}

function cloudHit(cid = "a", seq = 12) {
  return {
    conversation: { id: cid, type: "group" as const, name: "旧群名", avatar: "旧头像地址" },
    message: {
      id: "m" + seq,
      conversation_id: cid,
      seq,
      sender: { type: "user" as const, id: "peer" },
      sender_name: "小林",
      summary: "云端命中",
      created_at: "2026-12-11T01:02:03Z",
      body: { type: "text", content: "不能透传的原始正文" },
    },
  }
}

test("云端只按显式关键词搜索，使用当前可见会话投影摘要，不预取历史或触发已读", async (t) => {
  const { reader, client, list, events } = topicFixture()
  t.after(() => reader.close())
  list(room("older", undefined, 15))
  const count = events.length
  const hit = cloudHit()
  const requests: string[] = []
  client.messages.searchCloud = async (query) => {
    requests.push(query.keyword)
    assert.deepEqual(Object.keys(query), ["keyword"])
    return {
      items: [
        hit,
        cloudHit("missing"),
        cloudHit("older"),
        { ...hit, message: { ...hit.message, id: "bad", conversation_id: "b" } },
        { ...hit, message: { ...hit.message, id: "revoked", revoked_at: "now" } },
      ],
    }
  }
  for (const bad of ["  ", "林", "😀", "a".repeat(201)]) {
    await assert.rejects(reader.searchCloud("invalid", bad), { code: "invalid_keyword" })
  }
  await assert.rejects(reader.searchCloud("", "有效"), { code: "invalid_request" })
  await reader.local("云端")
  assert.equal(requests.length, 0)
  const result = await reader.searchCloud("first", "  云端 Search  ")
  assert.deepEqual(requests, ["云端 Search"])
  assert.deepEqual(result, [
    {
      kind: "message",
      id: "m12",
      conversationId: "a",
      conversationName: "a",
      conversationAvatarType: "group",
      conversationAvatarId: "a",
      senderName: "小林",
      summary: "云端命中",
      createdAt: hit.message.created_at,
    },
  ])
  assert.equal(events.length, count)
  await reader.searchCloud("unicode", "😀".repeat(200))
  assert.equal(requests.length, 2)
  const readonly = fixture()
  t.after(() => readonly.reader.close())
  await assert.rejects(readonly.reader.searchCloud("readonly", "拒绝"), {
    code: "conversation_unavailable",
  })
})

test("云端查询可单独取消，旧请求和旧窗口的迟到响应失效，不影响本地搜索", async (t) => {
  const { reader, client, notify } = topicFixture()
  t.after(() => reader.close())
  const requests: { signal: AbortSignal; reply: () => void }[] = []
  client.messages.searchCloud = (_query, options) =>
    new Promise((resolve) => {
      requests.push({ signal: options!.signal!, reply: () => resolve({ items: [cloudHit()] }) })
    })
  const first = reader.searchCloud("first", "第一")
  const next = reader.searchCloud("second", "第二")
  assert.ok(requests[0].signal.aborted)
  reader.cancelCloudSearch("first")
  requests[0].reply()
  await assert.rejects(first, { code: "cancelled" })
  assert.ok((await reader.local("本地")).items.length)
  assert.equal(requests[1].signal.aborted, false)
  reader.cancelCloudSearch("second")
  assert.ok(requests[1].signal.aborted)
  requests[1].reply()
  await assert.rejects(next, { code: "cancelled" })
  const updated = reader.searchCloud("updated", "已撤回")
  notify({ name: "messages.changed", data: { conversationId: "a", ids: ["m12"] } })
  requests[2].reply()
  assert.deepEqual(await updated, [])
  const lost = reader.searchCloud("lost", "会话失效")
  notify({ name: "conversations.changed", data: { ids: [], removed: ["a"] } })
  assert.ok(requests[3].signal.aborted)
  requests[3].reply()
  await assert.rejects(lost, { code: "cancelled" })
  const closed = reader.searchCloud("closed", "旧账号")
  reader.close()
  assert.ok(requests[4].signal.aborted)
  requests[4].reply()
  await assert.rejects(closed, { code: "cancelled" })
})

test("三端共享样例：桌面会话快照到列表第二行，发送者和真实提醒位置不丢失", () => {
  const { reader, list, rooms, topic } = topicFixture()
  for (const sample of previewCases) {
    const item = sample.row.type === "topic" ? topic : room("group")
    list({ ...item, ...sample.row })
    const conversation = conversationRow(rooms().find((r) => r.id === item.id)!)
    const actual = getConversationPreview(
      conversation,
      () => undefined,
      "me",
      !!sample.selected,
      sample.draft,
    )
    assert.deepEqual(actual, { description: sample.text, alertLabel: sample.label ?? null })
  }
  reader.close()
})

test("桌面列表仅交付可见会话的单行草稿；清空、隐藏和关闭后不回填", async () => {
  let current: { text: string } | null = { text: "新草稿" }
  const { reader, parent, list, notify, events } = topicFixture({
    async list() {
      return {
        a: { text: "  首行\n下一行 ", replyTarget: { id: "不发送引用" } },
        b: { text: "不显示", review: "text", following: { text: "下一句" } },
        hidden: { text: "不可见草稿" },
      }
    },
    async get() {
      return current
    },
  })
  const tick = () => new Promise<void>((done) => setImmediate(done))
  const update = (conversationId: string) =>
    notify({ name: "draft.changed", data: { conversationId } })
  const last = () => events.filter((e) => e.type === "draftPreviews").at(-1)?.items
  await tick()
  assert.deepEqual(last(), [
    ["a", "首行 下一行"],
    ["b", "下一句"],
  ])
  update("a")
  await tick()
  assert.deepEqual(last()?.[0], ["a", "新草稿"])
  current = null
  update("b")
  await tick()
  assert.deepEqual(last(), [["a", "新草稿"]])
  parent.hidden = true
  list()
  assert.deepEqual(last(), [])
  assert.doesNotMatch(JSON.stringify(events), /不可见草稿|不发送引用|不显示/)
  const count = events.length
  update("a")
  reader.close()
  await tick()
  assert.equal(events.length, count)
})

test("正式页保留链接、实体卡片和 Markdown 投票，过滤未授权地址和 SDK 额外字段", () => {
  const { reader, pages, message } = topicFixture()
  const id = randomUUID(),
    task = randomUUID()
  const show = (
    parsedBody: NonNullable<Page["messages"][number]["parsedBody"]>,
    choice?: object,
  ) => {
    const sample = page("a")
    Object.assign(sample.messages[0], { parsedBody: { ...parsedBody, secret: "不透传" }, choice })
    pages[0](sample)
    assert.ok(!JSON.stringify(message()).includes("不透传"))
    return displayMessage(message(), "a", "me")
  }
  const link = { type: "link", title: "文档", url: "https://example.com/path" } as const
  assert.deepEqual(show(link).body, link)
  const card = { type: "card" as const, title: "资料", description: "说明", url: link.url }
  for (const url of [
    link.url,
    ...["contact", "app", "group"].map((kind) => "jiying://" + kind + "/" + id),
    "jiying://task/" + id + "/" + task,
    "/projects/" + id + "?taskId=" + task,
    "/projects/" + id,
  ]) {
    assert.deepEqual(show({ ...card, url }).body, { ...card, url })
  }
  for (const url of [
    "file:///private",
    "javascript:alert(1)",
    "https://user:password@example.com",
    "//example.com",
    "/projects/" + id + "/extra",
    "jiying://contact/invalid",
  ]) {
    for (const body of [card, link]) {
      assert.equal(show({ ...body, url }).body.type, "text")
      assert.ok(!JSON.stringify(message()).includes(url))
    }
  }
  const poll = {
    type: "choice" as const,
    contentType: "markdown" as const,
    content: "**日期**",
    selection: "multiple" as const,
    options: [
      { id: "a", label: "甲" },
      { id: "b", label: "乙" },
    ],
  }
  assert.deepEqual(show(poll).body, poll)
  assert.equal(message().details?.choice, undefined)
  const voted = show(poll, {
    my_option_ids: ["b"],
    response_count: 2,
    options: [{ id: "b", response_count: 2 }],
  })
  assert.deepEqual(voted.body, poll)
  assert.deepEqual(voted.choice?.myOptionIds, ["b"])
  assert.equal(voted.choice?.options[1].responseCount, 2)
  reader.close()
})

test("任务卡片只授权当前窗口可见的任务，嵌套转发可打开，离页或撤回后立即失效", () => {
  const { reader, pages, message } = topicFixture()
  const projectId = randomUUID(),
    taskId = randomUUID()
  const sample = page("a")
  const card = {
    type: "card" as const,
    title: "任务",
    description: "任务说明",
    url: "/projects/" + projectId + "?taskId=" + taskId,
  }
  const link = { type: "link" as const, title: "文档", url: "https://example.com/docs" }
  const entry = {
    senderType: "user" as const,
    senderName: "甲",
    sentAt: "2026-01-01",
    summary: "不透传",
  }
  sample.messages[0].parsedBody = {
    type: "forward_bundle",
    itemCount: 2,
    items: [
      { ...entry, body: link },
      {
        ...entry,
        body: { type: "forward_bundle", itemCount: 1, items: [{ ...entry, body: card }] },
      },
    ],
  }
  pages[0](sample)
  const { body } = displayMessage(message(), "a", "me")
  assert.ok(body.type === "forward_bundle" && body.items[1].body.type === "forward_bundle")
  assert.deepEqual(body.items[0].body, link)
  assert.deepEqual(body.items[1].body.items[0].body, card)
  const verify = reader.taskCard(latest, projectId, taskId)
  assert.throws(() => reader.taskCard(latest, projectId, randomUUID()))
  assert.throws(() => reader.taskCard({ ...latest, requestId: "过期" }, projectId, taskId))
  sample.messages[0].revoked = true
  pages[0](sample)
  assert.throws(verify)
  assert.ok(!JSON.stringify(message()).includes(taskId))
  reader.close()
})

test("话题起点只展示经父会话核对的来源，独立于消息和翻页，撤回及删除收回附件", async () => {
  const { reader, topic, list, pages, events, access, notify } = topicFixture()
  list(topic)
  const query = { ...latest, conversationId: topic.id }
  reader.select(query)
  const fileId = randomUUID()
  const parent = page("a").messages[0]
  assert.ok(parent.sendStatus === "sent")
  parent.parsedBody = { type: "image", fileId, caption: "只读原图" }
  parent.attachmentRef = { type: "remote", fileId }
  access.client.messages.get = async () => parent
  const sourceMessage = {
    id: parent.id,
    seq: 2,
    conversation_id: "a",
    body: { type: "text", content: "不用旧快照" },
  }
  const sample = { ...page(topic.id, 1), sourceMessage }
  const show = async (input: Page) => {
    pages.at(-1)!(input)
    await new Promise<void>((resolve) => setImmediate(resolve))
    return events.filter((e) => e.type === "page").at(-1)!.page
  }
  for (const stale of [
    { ...sample, hasMoreBefore: true },
    { ...sample, sourceMessage: { ...sourceMessage, seq: 3 } },
    { ...sample, sourceMessage: { ...sourceMessage, conversation_id: "b" } },
  ])
    assert.equal((await show(stale)).source, undefined)
  const first = await show(sample)
  assert.deepEqual(
    first.messages.map((m) => m.seq),
    [1],
  )
  assert.equal(first.source?.media?.caption, "只读原图")
  assert.equal(first.source?.details, undefined)
  assert.ok(!JSON.stringify(first).includes(fileId))
  const key = first.source!.media!.key
  const assets = reader.media(scope).assets
  assert.equal(assets.find(key).item.kind, "image")
  parent.revoked = true
  notify({ name: "messages.changed", data: { conversationId: "a", ids: [parent.id] } })
  assert.throws(() => assets.find(key))
  assert.equal((await show(sample)).source, undefined)
  parent.revoked = false
  notify({ name: "messages.changed", data: { conversationId: "a", removedSeqs: [2] } })
  assert.equal((await show(sample)).source, undefined)
  reader.close()
})
test("切换会话后不回填话题来源，不为迟到的旧页签发媒体权限", async () => {
  const { reader, topic, list, pages, events, access } = topicFixture()
  list(topic)
  const source = page("a").messages[0]
  assert.ok(source.sendStatus === "sent")
  const fileId = randomUUID()
  source.parsedBody = { type: "image", fileId }
  source.attachmentRef = { type: "remote", fileId }
  let resolve!: (value: typeof source) => void
  access.client.messages.get = () =>
    new Promise((done) => {
      resolve = done
    })
  reader.select({ ...latest, conversationId: topic.id })
  pages.at(-1)!({
    ...page(topic.id, 1),
    sourceMessage: { id: source.id, seq: source.seq, conversation_id: "a" },
  })
  reader.select(latest)
  const count = events.length
  resolve(source)
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(events.length, count)
  assert.deepEqual(reader.media(scope).assets.keysForFile(fileId), [])
  reader.close()
})

test("话题撤回附带系统消息时，旧摘要不能重新出现在来源气泡", async () => {
  const { reader, access, topic, list, send, message, notify } = topicFixture()
  list(topic)
  const raw = {
    conversation_id: topic.id,
    archived: false,
    recent_replies: [
      {
        id: "m3",
        created_at: "2026-02-01T10:00:00Z",
        sender: { type: "user", id: "me" },
        summary: "将要撤回",
      },
    ],
  }
  send(raw)
  assert.equal(message().topic?.recentReplies.length, 1)
  access.client.messages.get = async () => ({ ...page(topic.id, 3).messages[0], revoked: true })
  notify({ name: "messages.changed", data: { conversationId: topic.id, ids: ["m3", "system"] } })
  await Promise.resolve()
  assert.deepEqual(message().topic?.recentReplies, [])
  send(raw)
  assert.deepEqual(message().topic?.recentReplies, [])
  reader.close()
})
test("对话侧栏仅隐藏超过一小时的已读话题，保留未读、当前话题与普通会话", () => {
  const { reader, topic, list, rooms } = topicFixture()
  const now = Date.parse("2026-12-29T12:00:00Z")
  const cutoff = now - 60 * 60 * 1000
  const old = { ...topic, createdAt: cutoff - 1, unreadCount: 0 }
  list(old)
  const all = rooms().map(conversationRow)
  const sidebar = (selected?: string) => sidebarConversations(all, selected, now)
  assert.deepEqual(
    sidebar().visible.map((r) => r.id),
    ["a", "b"],
  )
  assert.equal(sidebar().nextExpiry, Infinity)
  assert.deepEqual(sidebar(topic.id).visible, all)
  assert.equal(sidebar("a").visible.length, 2)
  assert.equal(rooms().length, 3, "隐藏不删除话题，也不影响搜索和定位")
  list({ ...old, muted: true, unreadCount: 1 })
  const unread = sidebarConversations(rooms().map(conversationRow), undefined, now)
  assert.equal(unread.visible.length, 3)
  assert.equal(unread.nextExpiry, Infinity)
  reader.close()
})

test("空话题按创建时间到期，新消息先到时间也能恢复展示并重新计时", () => {
  const { reader, topic, list, rooms } = topicFixture()
  const start = Date.parse("2026-12-29T12:00:00Z")
  const hour = 60 * 60 * 1000
  const empty = { ...topic, createdAt: start, unreadCount: 0 }
  list(empty)
  const sidebar = (now: number) => sidebarConversations(rooms().map(conversationRow), "a", now)
  assert.equal(sidebar(start).nextExpiry, start + hour + 1)
  assert.equal(sidebar(start + hour).visible.length, 3)
  const now = start + hour + 1
  assert.equal(sidebar(now).visible.length, 2)
  const updated = { ...empty, lastMessageSeq: 1, lastMessageAt: now }
  list(updated)
  const result = sidebar(now)
  assert.equal(result.nextExpiry, now + hour + 1)
  assert.deepEqual(
    groupConversationList(result.visible).pinned.map((r) => r.id),
    ["a", topic.id],
  )
  list({ ...updated, historyVisibleFromSeq: 2 })
  assert.equal(sidebar(now).visible.length, 2)
  reader.close()
})

test("话题列表先到也必须匹配来源序号，隐藏和父会话历史收缩不泄露旧预览", () => {
  const { reader, topic, list, message } = topicFixture()
  list({ ...topic, source_message_seq: 3 })
  assert.equal(message().topic, undefined)
  reader.close()
  const other = topicFixture()
  other.list(other.topic)
  assert.equal(other.message().topic?.conversationId, other.topic.id)
  other.list({ ...other.topic, hidden: true })
  assert.equal(other.message().topic, undefined)
  assert.equal(other.message().details?.canStartTopic, false)
  other.parent.history_visible_from_seq = 3
  other.list(other.topic)
  assert.equal(
    other.rooms().some((r) => r.id === other.topic.id),
    false,
  )
  assert.throws(() => other.reader.messageActions(latest))
  other.reader.close()
})
test("话题回执来源序号不匹配不建立关联，补读期间切页不能选中旧话题", async () => {
  const { reader, access, topic, message, rooms, send } = topicFixture()
  access.client.topics.create = async () => ({
    conversation: {
      id: topic.id,
      type: "topic",
      topic: {
        parent_conversation_id: "a",
        source_message_id: "m2",
        source_message_seq: 5,
        archived: false,
      },
    },
  })
  await assert.rejects(
    reader.messageActions(latest).topic({ ...latest, action: "create", messageId: "m2" }),
    { code: "unconfirmed" },
  )
  assert.equal(message().topic, undefined)
  send({ conversation_id: topic.id, archived: false })
  const opening = reader.tools(scope).selectTopic({ ...latest, id: topic.id })
  reader.deselect(latest)
  await assert.rejects(opening, { code: "conversation_unavailable" })
  assert.ok(!rooms().some((r) => r.id === topic.id))
  reader.close()
})
test("创建空话题立即关联原气泡、跟随置顶父会话，回复与归档不依赖翻页", async () => {
  const { reader, topic, list, send, message, rooms } = topicFixture()
  const action = { ...latest, action: "create" as const, messageId: "m2" }
  const commands = reader.messageActions(latest)
  assert.equal((await commands.topic(action)).syncPending, false)
  assert.deepEqual(displayMessage(message(), "a", "me").topic, {
    conversationId: topic.id,
    archived: false,
    recentReplies: [],
  })
  assert.equal(message().details?.canStartTopic, false)
  const { pinned, regular } = groupConversationList(rooms().map(conversationRow))
  assert.deepEqual(
    pinned.map((r) => r.name),
    ["a", "新话题"],
  )
  assert.equal(pinned[1].topic?.sourceMessageId, "m2")
  assert.deepEqual(
    regular.map((r) => r.id),
    ["b"],
  )
  send()
  await assert.rejects(commands.topic(action), { code: "invalid_action" })
  const lastMessage = {
    id: "reply",
    seq: 1,
    type: "text",
    sender: { type: "user", id: "me" },
    senderId: "me",
    senderName: null,
    summary: "新回复",
    createdAt: 1000,
    revoked: false,
  }
  list({ ...topic, lastMessageSeq: 1, lastMessage })
  assert.equal(message().topic?.recentReplies[0].summary, "新回复")
  list({ ...topic, lastMessageSeq: 1, lastMessage: { ...lastMessage, revoked: true } })
  assert.deepEqual(message().topic?.recentReplies, [])
  list({ ...topic, archived: true })
  assert.equal(message().topic?.archived, true)
  assert.equal(
    rooms().some((r) => r.id === topic.id),
    false,
  )
  assert.throws(() => reader.select({ ...latest, conversationId: topic.id }))
  reader.close()
})
test("归档回执立即关闭话题，旧列表和旧来源快照不能恢复入口或再次创建", async () => {
  const { reader, access, topic, list, pages, rooms, message } = topicFixture()
  list(topic)
  const query = { ...latest, conversationId: topic.id, requestId: "child" }
  reader.select(query)
  pages[1](page(topic.id))
  const meta = { ...topic, parent_conversation_id: "a" }
  access.client.topics.get = async () =>
    ({
      conversation: { id: topic.id, topic: meta },
      parentConversation: { id: "a" },
      canArchive: true,
    }) as never
  access.client.topics.archive = async () => ({
    conversation: { id: topic.id, topic: { ...meta, archived: true } },
  })
  await reader.writer(query).topic({ ...query, action: "archive" })
  assert.throws(() => reader.writer(query))
  list(topic)
  assert.ok(!rooms().some((r) => r.id === topic.id))
  reader.select({ ...latest, requestId: "back" })
  const sample = page("a")
  sample.messages[0].topic = { conversation_id: topic.id, archived: false }
  pages[2](sample)
  assert.equal(message().topic?.archived, true)
  assert.equal(message().details?.canStartTopic, false)
  reader.close()
})
test("话题创建后的补读失败保留入口，不授予写权限也不重复提交", async () => {
  const { reader, access, topic, send, message, rooms } = topicFixture()
  const command = reader.messageActions(latest)
  const action = { ...latest, action: "create" as const, messageId: "m2" }
  const get = access.client.conversations.get
  access.client.conversations.get = async () => {
    throw Error("断网")
  }
  assert.deepEqual(await command.topic(action), { id: topic.id, syncPending: true })
  send()
  assert.equal(message().topic?.conversationId, topic.id)
  assert.ok(!rooms().some((r) => r.id === topic.id))
  await assert.rejects(command.topic(action), { code: "invalid_action" })
  access.client.conversations.get = get
  assert.equal(await reader.tools(scope).selectTopic({ ...latest, id: topic.id }), topic.id)
  reader.select({ ...latest, conversationId: topic.id })
  reader.close()
})
test("来源消息先到时仅保留三条合法话题摘要，校验打开目标，撤回后不再展示", async () => {
  const { reader, access, topic, list, send, message, pages, rooms } = topicFixture()
  const raw = {
    conversation_id: topic.id,
    archived: false,
    recent_replies: [1, 2, 3, 4, 5].map((i) => ({
      id: "r" + i,
      created_at: "2026-02-01T10:00:00Z",
      sender: { id: "s", type: i === 5 ? "system" : "app" },
      summary: String(i),
      url: "私密地址",
    })),
  }
  send(raw)
  assert.deepEqual(
    message().topic?.recentReplies.map((r) => r.summary),
    ["2", "3", "4"],
  )
  assert.doesNotMatch(JSON.stringify(message()), /私密地址/)
  const api = reader.tools(scope)
  await assert.rejects(api.selectTopic({ ...latest, id: "other" }))
  const open = () => api.selectTopic({ ...latest, id: topic.id })
  access.client.conversations.get = async () => ({ ...topic, source_message_seq: 3 })
  await assert.rejects(open())
  access.client.conversations.get = async () => ({ ...topic, participating: false })
  assert.equal(await open(), topic.id)
  assert.equal(rooms().find((r) => r.id === topic.id)?.canSend, false)
  const sample = page("a")
  Object.assign(sample.messages[0], { revoked: true, topic: raw })
  pages[0](sample)
  list(topic)
  assert.equal(message().topic, undefined)
  await assert.rejects(open())
  reader.close()
})
test("主窗收到连接首值，重复同步不重读列表，视图关闭后拒绝旧状态", () => {
  const { reader, events, lists, ready, change } = fixture()
  assert.deepEqual(events[0], { ...scope, type: "connection", state: "ready" })
  assert.equal(lists.length, 1)
  lists[0]([])
  const count = events.length
  change({ ...ready, lastFullSync: "complete" })
  assert.equal(lists.length, 1)
  assert.equal(events.length, count)
  change({ ...ready, connection: "disconnected" })
  change(ready)
  assert.equal(lists.length, 2)
  reader.close()
  change({ ...ready, connection: "disconnected" })
  assert.equal(events.length, count + 2)
})
test("新字段投影只交付公开消息，冲突的历史起点从严，撤回时间屏蔽旧正文", () => {
  const { reader, lists, events, pages } = fixture()
  lists[0]([{ ...room("a"), historyVisibleFromSeq: 3, lastReadSeq: 6, confirmedReadSeq: 2 }])
  const result = events.at(-1)!
  assert.equal(result.type === "rooms" && result.rooms[0].lastRead, 6)
  reader.select(latest)
  const sample = page("a")
  sample.messages.push(
    {
      ...page("a", 3).messages[0],
      sender: undefined,
      senderId: "u",
      senderType: "user",
      senderName: "小林",
      createdAt: 1000,
      replyToMessageId: "old",
    },
    { ...page("a", 4).messages[0], revokedAt: 1000 },
  )
  pages[0](sample)
  const last = events.at(-1)!
  assert.ok(last.type === "page")
  assert.deepEqual(
    last.page.messages.map((m) => m.seq),
    [3, 4],
  )
  const [row, removed] = last.page.messages
  assert.equal(row.author, "小林")
  assert.equal(row.time, new Date(1000).toISOString())
  assert.equal(row.replyTo, "old")
  assert.equal(removed.kind, "revoked")
  assert.equal(removed.content, undefined)
})
test("私聊、应用与非群话题只可提及内置助手，名称随资料更新，群话题仍使用父群名单", async () => {
  const { client, reader: prior, pages, lists } = fixture()
  prior.close()
  const assistantId = "00000000-0000-0000-0000-000000000001"
  const token = "{(@app/" + assistantId + ")}"
  const sent: unknown[] = [],
    groups: string[] = []
  const access = {
    focused: () => true,
    client: {
      drafts: {
        bind() {
          let change!: (state: { body: unknown }) => void
          return {
            ready: Promise.resolve(),
            watch(fn: typeof change) {
              change = fn
              fn({ body: null })
              return () => {}
            },
            update(body: unknown) {
              change({ body })
            },
            async send(state: { body: object }, compose: (body: object) => unknown) {
              sent.push(compose(state.body))
            },
            async sendOther(_kind: string, dispatch: () => Promise<void>) {
              await dispatch()
            },
            close: async () => {},
          }
        },
      },
      typing: { watch: () => () => {} },
      messages: { sendImage: async ({ caption }: { caption: string }) => sent.push(caption) },
      contacts: {
        async listGroupMembers(id: string) {
          groups.push(id)
          return []
        },
      },
    },
  } as unknown as NonNullable<Parameters<typeof createChatReader>[3]>
  const reader = createChatReader(client, "me", () => true, access)
  reader.start(scope, () => {})
  const publish = (name?: string) =>
    lists.at(-1)!([
      { ...room("direct"), type: "direct", canSend: true },
      { ...room("app"), type: "app", canSend: true, name: "普通应用" },
      { ...room("group"), canSend: true },
      ...["direct", "app", "group"].map((id) => ({
        ...room(id + "Topic", id),
        source_message_id: id + "Source",
        source_message_seq: 2,
        participating: true,
        canSend: true,
      })),
      ...(name
        ? [{ ...room("assistant"), type: "app" as const, isBuiltinAssistant: true, name }]
        : []),
    ])
  publish()
  for (const conversationId of ["direct", "app", "directTopic", "appTopic"]) {
    const input = { ...latest, conversationId }
    reader.select(input)
    pages.at(-1)!(page(conversationId))
    const writer = reader.writer(input)
    if (conversationId === "direct") {
      assert.equal((await writer.members())[0].label, "茉莉")
      publish("小助理")
    }
    const choices = await writer.members()
    assert.equal(choices.length, 1)
    const { avatarKey, ...choice } = choices[0]
    assert.deepEqual(choice, { id: assistantId, label: "小助理", targetType: "app" })
    assert.deepEqual(reader.media(scope).assets.find(avatarKey!).source, {
      type: "avatar",
      kind: "app",
      id: assistantId,
    })
    const content = {
      text: "@小助理 你好",
      markdown: false,
      replyTarget: null,
      mentions: [{ ...choice, start: 0, end: 4 }],
    }
    for (const invalid of [
      { id: randomUUID() },
      { targetType: "user" as const },
      { id: "all", targetType: "all" as const },
    ]) {
      assert.throws(
        () =>
          writer.edit({
            ...input,
            editSeq: 1,
            content: { ...content, mentions: [{ ...content.mentions[0], ...invalid }] },
          }),
        { code: "invalid_draft" },
      )
    }
    const snapshotId = writer.edit({ ...input, editSeq: 1, content })
    const image = {
      kind: "image" as const,
      source: "sample",
      name: "图片",
      contentType: "image/png",
    }
    await assert.rejects(
      writer.sendMedia(snapshotId, { ...image, caption: "{(@user/all)}" }, async () => {}),
      { code: "mention_unavailable" },
    )
    await writer.sendMedia(snapshotId, { ...image, caption: token }, async () => {})
    await writer.submit({ ...input, snapshotId, editSeq: 1 })
    assert.deepEqual(sent.splice(0), [token, { type: "text", content: token + " 你好" }])
  }
  assert.deepEqual(groups, [])
  const input = { ...latest, conversationId: "groupTopic" }
  reader.select(input)
  assert.deepEqual(
    (await reader.writer(input).members()).map((m) => m.id),
    ["all"],
  )
  assert.deepEqual(groups, ["group"])
  reader.close()
})

test("历史页允许当前会话编辑和发送，失焦时按会话最新序号标已读，离页后失效", async () => {
  const { client, reader: prior } = fixture()
  prior.close()
  const events: ReadUpdate[] = []
  let publish!: Parameters<Client["messages"]["watch"]>[1]
  let release!: Parameters<Client["conversations"]["watch"]>[1]
  client.conversations.watch = (_, fn) => {
    release = fn
    fn([{ ...room("a"), canSend: true }])
    return () => {}
  }
  client.messages.watch = (_, fn) => {
    publish = fn
    return () => {}
  }
  const calls: unknown[] = []
  const sent: unknown[] = []
  const reads: number[] = []
  let focused = true
  let changed!: (state: { body: unknown }) => void
  const access = {
    client: {
      drafts: {
        bind: () => ({
          ready: Promise.resolve(),
          watch(fn: typeof changed) {
            changed = fn
            fn({ body: null })
            return () => {}
          },
          update(body: unknown) {
            changed({ body })
          },
          async send(state: { body: object }, compose: (body: object) => unknown) {
            sent.push(compose(state.body))
          },
          close: async () => {},
        }),
      },
      conversations: { markRead: async (_: string, seq: number) => reads.push(seq) },
      messages: { react: async (input: unknown) => calls.push(input) },
    },
    focused: () => focused,
  } as unknown as Parameters<typeof createChatReader>[3]
  const reader = createChatReader(client, "me", () => true, access)
  reader.start(scope, (e) => events.push(e))
  const input = { ...latest, mode: "before" as const, seq: 10 }
  reader.select(input)
  publish(page("a"))
  const result = events.at(-1)!
  assert.ok(result.type === "page" && result.page.messages[0].details?.canReact)
  assert.equal(result.page.outbox, undefined)
  assert.equal(reader.foreground(), undefined)
  assert.deepEqual(reader.recordingTarget(), {
    ...scope,
    conversationId: input.conversationId,
    requestId: input.requestId,
  })
  focused = false
  assert.equal(reader.recordingTarget(), undefined)
  focused = true
  const editor = reader.writer(input)
  const content = { text: "历史页发送", mentions: [], markdown: false, replyTarget: null }
  const snapshotId = editor.edit({ ...input, editSeq: 1, content })
  await editor.submit({ ...input, editSeq: 1, snapshotId })
  assert.deepEqual(sent, [{ type: "text", content: "历史页发送" }])
  assert.throws(() => reader.writer({ ...input, requestId: "stale" }), {
    code: "conversation_unavailable",
  })
  assert.throws(() => reader.writer({ ...input, conversationId: "other" }), {
    code: "conversation_unavailable",
  })
  focused = false
  release([{ ...room("a"), canSend: true, lastMessageSeq: 21, lastReadSeq: 20 }])
  await editor.read({ ...input, seq: 2 })
  assert.deepEqual(reads, [])
  await editor.read({ ...input, seq: 21 })
  assert.deepEqual(reads, [21])
  focused = true
  const action = { ...input, messageId: "m2", text: "赞", reacted: true }
  const operations = reader.messageActions(input)
  await assert.rejects(operations.react({ ...action, messageId: "hidden" }))
  await operations.react(action)
  release([{ ...room("a"), canSend: false }])
  assert.equal(reader.recordingTarget(), undefined)
  assert.throws(() => editor.edit({ ...input, editSeq: 2, content }))
  release([{ ...room("a", undefined, 3), canSend: true }])
  await editor.read({ ...input, seq: 20 })
  assert.deepEqual(reads, [21])
  await assert.rejects(operations.react(action))
  assert.throws(() => reader.messageActions(input))
  assert.throws(() => reader.writer(input))
  assert.equal(calls.length, 1)
  reader.close()
})

test("只读页和搜索只投影合并转发摘要，不能取得子正文、表情和媒体访问键", async () => {
  const { reader, events, pages, client } = fixture()
  const sample = page("a")
  sample.messages[0].parsedBody = {
    type: "forward_bundle",
    itemCount: 1,
    items: [
      {
        senderName: "隐去署名",
        senderType: "user",
        sentAt: "2026-01-01",
        summary: "不显示",
        body: { type: "image", fileId: "不显示", caption: "子正文" },
      },
    ],
  }
  reader.select(latest)
  pages[0](sample)
  const last = events.at(-1)!
  assert.equal(last.type, "page")
  assert.equal(last.page.messages[0].text, "[合并转发] 1 条消息")
  assert.equal(last.page.messages[0].bundle, undefined)
  assert.throws(() => reader.media(scope))
  client.messages.search = async () => ({ items: sample.messages, nextCursor: null })
  const result = await reader.search({ ...scope, keyword: "转发" })
  assert.equal(result.hits[0].snippet, "[合并转发] 1 条消息")
  assert.doesNotMatch(JSON.stringify([result, last]), /隐去署名|不显示|子正文/)
  reader.close()
})
test("只读快照不泄漏不可见会话、跨会话消息、未确认行及已撤回正文", () => {
  const { reader, events, pages } = fixture()
  assert.deepEqual(events[1].type === "rooms" && events[1].rooms.map((r) => r.id), [
    "a",
    "b",
    "topic",
  ])
  assert.throws(() => reader.select({ ...latest, conversationId: "hidden" }), {
    code: "conversation_unavailable",
  })
  reader.select(latest)
  assert.throws(() => reader.writer(latest), { code: "conversation_unavailable" })
  assert.equal(reader.recordingTarget(), undefined)
  const sample = page("a")
  sample.messages.push(
    ...page("b").messages,
    { ...page("a", 3).messages[0], revoked: true },
    {
      sendStatus: "failed",
      localCreatedAt: 1,
      clientMessageId: "key",
      localId: 1,
      conversationId: "a",
      conversation_id: "a",
    },
  )
  pages[0](sample)
  const last = events.at(-1)!
  assert.deepEqual(last.type === "page" && last.page.messages.map((m) => m.text), [
    "可见消息",
    "消息已撤回",
  ])
  assert.throws(() => reader.select({ ...latest, mode: "after", seq: -1 }), {
    code: "invalid_request",
  })
})
test("父会话撤权后旧列表、旧搜索及旧页面都不能恢复历史或子话题", async () => {
  const { reader, lists, events, pages, notify } = fixture()
  reader.select({ ...latest, conversationId: "topic" })
  const search = reader.search({ ...scope, keyword: "可见" })
  notify({ name: "conversations.changed", data: { ids: [], removed: ["a"] } })
  await assert.rejects(search, { code: "cancelled" })
  const count = events.length
  lists[0]([room("a"), room("topic", "a")])
  pages[0](page("topic"))
  assert.equal(events.length, count)
  const last = events.at(-1)!
  assert.deepEqual(last.type === "rooms" && last.rooms.map((r) => r.id), ["b"])
  assert.throws(() => reader.select(latest), { code: "conversation_unavailable" })
})
test("最后一项撤权后不重复请求空列表，新增可见项时重新建立订阅", () => {
  const { lists, notify } = fixture()
  const lost = { name: "conversations.changed" as const, data: { ids: [], removed: ["a", "b"] } }
  notify(lost)
  notify(lost)
  assert.equal(lists.length, 1)
  notify({ name: "conversations.changed", data: { ids: ["new"], removed: [] } })
  assert.equal(lists.length, 2)
})
test("切到通讯录只释放消息页，列表继续更新，迟到的离页请求不能关闭新会话", () => {
  const { reader, lists, pages, events, stopCount } = fixture()
  reader.select(latest)
  assert.equal(reader.foreground(), "a")
  reader.deselect(latest)
  assert.equal(reader.foreground(), undefined)
  assert.equal(stopCount(), 1)
  const count = events.length
  pages[0](page("a"))
  assert.equal(events.length, count)
  lists[0]([{ ...room("a"), unreadCount: 7 }, room("b")])
  const update = events.at(-1)!
  assert.equal(update.type === "rooms" && update.rooms[0].unread, 7)
  reader.select({ ...latest, requestId: "new" })
  reader.deselect(latest)
  assert.equal(reader.foreground(), "a")
  assert.equal(lists.length, 1)
  reader.close()
})
test("翻页、重新挂载和换号都丢弃迟到回调；旧窗口不得关闭新订阅", () => {
  const { reader, pages, events, expire, stopCount } = fixture()
  reader.select(latest)
  reader.select({ ...latest, mode: "before", seq: 10, requestId: "prev" })
  const count = events.length
  pages[0](page("a"))
  assert.equal(events.length, count)
  reader.start({ ...scope, viewId: "new" }, (e) => events.push(e))
  assert.deepEqual(events.at(-1), { ...scope, viewId: "new", type: "connection", state: "ready" })
  assert.throws(() => reader.stop(scope), { code: "conversation_unavailable" })
  expire()
  pages[1](page("a"))
  reader.close()
  assert.equal(events.length, count + 1)
  assert.equal(stopCount(), 8)
})
test("通知定位到末条保留高亮而不固定上界，后续新消息不必等自己发言", async () => {
  const { reader, client, pages, events } = fixture()
  const watch = client.messages.watch
  client.messages.watch = (q, receive, fail) => {
    assert.deepEqual(q, { conversationId: "a", limit: 40 })
    return watch(q, receive, fail)
  }
  client.messages.locate = async () => ({ ...page("a", 20), targetIndex: 0 })
  reader.select({ ...latest, mode: "locate", messageId: "m20" })
  await new Promise((r) => setImmediate(r))
  pages[0](page("a", 20))
  const first = events.at(-1)
  assert.ok(first?.type === "page" && first.range?.mode === "latest")
  assert.equal(first.range.focusMessageId, "m20")
  assert.equal(reader.foreground(), "a")
  pages[0](page("a", 21))
  const next = events.at(-1)
  assert.ok(next?.type === "page" && next.page.messages.at(-1)?.seq === 21)
  reader.close()
})

test("离线定位末条时有缺口，补齐后自动跟随新消息，切换会话后迟到快照无效", async () => {
  const { reader, client, pages, events } = fixture()
  const gap = { ...page("a", 20), gap: true }
  client.messages.locate = async () => ({ ...gap, targetIndex: 0 })
  const watch = client.messages.watch
  const queries: Parameters<Client["messages"]["watch"]>[0][] = []
  client.messages.watch = (q, fn, fail) => {
    queries.push(q)
    return watch(q, fn, fail)
  }
  reader.select({ ...latest, mode: "locate", messageId: "m20" })
  await new Promise((r) => setImmediate(r))
  pages[0](gap)
  assert.equal(reader.foreground(), undefined)
  pages[0](page("a", 20))
  assert.equal(reader.foreground(), "a")
  assert.equal(queries.at(-1)?.beforeSeq, undefined)
  const repaired = events.at(-1)
  assert.ok(repaired?.type === "page" && repaired.range?.mode === "latest")
  assert.equal(repaired.range.focusMessageId, "m20")
  pages[0](page("a", 21))
  const next = events.at(-1)
  assert.ok(next?.type === "page" && next.page.messages.at(-1)?.seq === 21)
  reader.select({ ...latest, conversationId: "b", requestId: "other" })
  const count = events.length
  pages[0](page("a", 22))
  assert.equal(events.length, count)
  assert.equal(reader.foreground(), "b")
  reader.close()
})

test("定位到历史消息仍保留范围，不能让推送移动阅读位置", async () => {
  const { reader, client, pages } = fixture()
  const watch = client.messages.watch
  client.messages.watch = (q, receive, fail) => {
    assert.equal(q.beforeSeq, 3)
    return watch(q, receive, fail)
  }
  client.messages.locate = async () => ({ ...page("a"), hasMoreAfter: true, targetIndex: 0 })
  reader.select({ ...latest, mode: "locate", messageId: "m2" })
  await new Promise((r) => setImmediate(r))
  assert.equal(pages.length, 1)
  assert.equal(reader.foreground(), undefined)
  reader.close()
})

test("只收到摘要也能补读右侧消息页，正常事件先到不请求网络", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const { reader, client, lists, pages, events } = fixture()
  let calls = 0
  client.sync = async () => {
    calls++
    return { failed: [] }
  }
  client.messages.list = async (query) => {
    assert.equal(query.localOnly, true)
    return page("a", 21)
  }
  reader.select(latest)
  pages[0](page("a", 20))
  lists[0]([{ ...room("a"), lastMessageSeq: 21 }])
  t.mock.timers.tick(500)
  await new Promise((r) => setImmediate(r))
  const next = events.at(-1)
  assert.ok(next?.type === "page" && next.page.messages.at(-1)?.seq === 21)
  assert.equal(calls, 0)
  reader.close()
})

test("定位核对目标身份，历史起点收缩同步清除旧页，原消息不可再次定位", async () => {
  const { reader, lists, pages, events } = fixture()
  reader.select({ ...latest, mode: "locate", messageId: "wrong" })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(events.at(-1)?.type, "error")
  assert.equal(pages.length, 0)
  reader.select(latest)
  lists[0]([room("a", undefined, 5)])
  const count = events.length
  pages[0](page("a"))
  assert.equal(events.length, count)
  assert.deepEqual((await reader.search({ ...scope, keyword: "旧消息" })).hits, [])
})
