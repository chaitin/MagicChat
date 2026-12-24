import { test } from "node:test"
import {
  collectMessageResources,
  createHistoryPresenter,
  buildPresentedMessages,
} from "../src/domain/messages/message-presenter.ts"
import type { ClientConversation, ClientMessage, ClientUser } from "../src/core/models.ts"
import assert from "node:assert/strict"
import {
  observeHistory,
  visibleHistoryTargets,
  visibleReadSeq,
  type HistorySnapshot,
} from "../src/features/conversation/history/history.ts"
import { historyPageSource } from "../src/features/conversation/history/history-page-source.ts"
import { createMessageListBuilder } from "../src/features/conversation/messages/message-list-items.ts"
import type { PresentedMessage } from "../src/domain/messages/message-presenter.ts"
import type { SDKMessagePage } from "../src/adapters/sdk/contracts.ts"
import {
  findCloudMessages,
  findMessages,
  locateMessage,
  observeLocated,
  type LocatedWindow,
  messageResults,
  validCloudKeyword,
} from "../src/features/conversation/history/message-search.ts"

function message(seq: number) {
  return {
    id: String(seq),
    conversation_id: "room",
    conversationId: "room",
    seq,
    sendStatus: "sent",
    created_at: "2026-12-01T00:00:00Z",
    body: { type: "text", content: "测试" },
    sender: { id: "user", type: "user" },
  }
}
test("定位以 SDK 的目标下标核对身份，按聊天列表顺序呈现；拒绝错号、错会话和已撤回的目标", async () => {
  const signal = new AbortController().signal
  const target = message(5)
  const page = { messages: [message(2), target, message(7)], targetIndex: 1, gap: true, hasMoreBefore: false }
  const locate = () => locateMessage({ locate: async () => page }, "room", "5", signal)
  const view = await locate()
  assert.deepEqual(
    view.messages.map((m) => m.seq),
    [7, 5, 2],
  )
  assert.ok(view.gap)
  page.targetIndex = 0
  await assert.rejects(locate(), /missing_target/)
  page.targetIndex = 1
  page.messages[0].conversationId = "another"
  await assert.rejects(locate(), /会话不匹配/)
  page.messages[0] = message(2)
  Object.assign(target, { revoked_at: "2026-12-01T00:01:00Z" })
  await assert.rejects(locate())
})

test("云端关键词按字符限长，只提交关键词并保留可定位的摘要，拒绝串号及撤回结果", async () => {
  const signal = new AbortController().signal
  const calls: unknown[] = []
  const hit = { conversation: { id: "room" }, message: { ...message(3), summary: "匹配摘要" } }
  const api = {
    async searchCloud(query: unknown, options?: { signal: AbortSignal }) {
      calls.push(query)
      assert.equal(options?.signal, signal)
      return {
        items: [
          hit,
          { ...hit, conversation: { id: "other" } },
          { ...hit, message: { ...hit.message, revoked_at: "now" } },
        ],
      }
    },
  }
  for (const keyword of [" 字 ", "a".repeat(201)])
    await assert.rejects(findCloudMessages(api, keyword, signal), /invalid_keyword/)
  assert.equal(validCloudKeyword("𠀀".repeat(200)), true)
  assert.deepEqual(await findCloudMessages(api, "  计划 &  ", signal), {
    next: null,
    hits: [{ id: "3", conversationId: "room", seq: 3, summary: "匹配摘要" }],
  })
  assert.deepEqual(calls, [{ keyword: "计划 &" }])
})

test("定位窗口依次读取稀疏序号两侧，页内去重，网络错误保留已有历史，撤权拦截迟到页", async () => {
  const seen: (LocatedWindow | undefined | null)[] = []
  let notify!: (event: { name: string; data: unknown }) => void
  const newer = Promise.withResolvers<SDKMessagePage>()
  let attempts = 0
  const reader = observeLocated(
    {
      subscribe(fn) {
        notify = fn
        return () => {}
      },
      messages: {
        async locate() {
          return {
            targetIndex: 1,
            messages: [message(5), message(7), message(10)],
            gap: false,
            hasMoreBefore: true,
            hasMoreAfter: true,
          }
        },
        async list(query) {
          if (query.beforeSeq === 5) {
            if (++attempts === 1) throw Error("离线")
            return { messages: [message(1), message(3), message(3), message(5)], hasMoreBefore: false }
          }
          if (query.afterSeq === 10)
            return {
              messages: [message(10), message(15), message(19)],
              hasMoreBefore: true,
              hasMoreAfter: true,
            }
          assert.equal(query.afterSeq, 19)
          return newer.promise
        },
      },
    },
    "room",
    "parent",
    "7",
    (value) => seen.push(value),
  )
  await new Promise((resolve) => setImmediate(resolve))
  await reader.more("older")
  assert.equal(seen.at(-1)?.failed, "older")
  assert.equal(seen.at(-1)?.messages.length, 3)
  await Promise.all([reader.more("older"), reader.more("older")])
  assert.equal(attempts, 2)
  await reader.more("newer")
  assert.deepEqual(
    seen.at(-1)?.messages.map((m) => m.seq),
    [19, 15, 10, 7, 5, 3, 1],
  )
  assert.equal(seen.at(-1)?.older, false)
  const late = reader.more("newer")
  notify({ name: "members.revoked", data: { groupId: "parent" } })
  newer.resolve({ messages: [message(22)], hasMoreBefore: true })
  await late
  assert.equal(seen.at(-1), null)
  reader.close()
})

test("本地搜索透传游标，剔除非已确认、跨会话和重复命中，隐藏或失权后不再展示摘要", async () => {
  const api = {
    async search(q: { cursor?: string | null }) {
      assert.equal(q.cursor, "before")
      return {
        items: [
          message(1),
          message(1),
          { ...message(2), sendStatus: "pending" },
          { ...message(3), revoked_at: "now" },
          { ...message(4), conversation_id: "other" },
        ],
        nextCursor: "next",
      }
    },
  }
  const { hits, next } = await findMessages(api, "测试", "before", new AbortController().signal)
  assert.equal(next, "next")
  assert.ok(!JSON.stringify(hits).includes("body"))
  const row = {
    id: "room",
    name: "会话",
    type: "group" as const,
    hidden: false,
    createdAt: null,
    parentId: null,
    muted: false,
    pinned: false,
    isBuiltinAssistant: false,
    unreadCount: 0,
    mentioned: false,
    lastReadSeq: 0,
    lastMessageSeq: 4,
  }
  assert.deepEqual(
    messageResults([row], hits).map((r) => r.message.id),
    ["1"],
  )
  assert.deepEqual(messageResults([{ ...row, hidden: true }], hits), [])
  assert.deepEqual(messageResults([{ ...row, history_visible_from_seq: 2 }], hits), [])
  assert.deepEqual(messageResults([], hits), [])
})

test("翻页复用未变气泡，但原消息补到、撤回或切换资料时必须重算引用与操作权限", () => {
  const context = {
    contacts: { users: [], groups: [], apps: [] },
    conversation: {
      id: "room",
      type: "group",
      members: [],
      canModerateMessages: false,
    } as unknown as ClientConversation,
    currentUser: { id: "me" } as ClientUser,
    resolveMentionLabel: () => undefined,
  }
  const row = (id: string): ClientMessage => ({
    id,
    conversationId: "room",
    seq: Number(id),
    createdAt: "2026-12-01T00:00:00Z",
    clientMessageId: id,
    sender: { type: "user", id: "sender" },
    body: { type: "text", content: "消息" + id },
    reactionVersion: 0,
    reactions: [],
  })
  const recent = row("3"),
    reply = { ...row("2"), replyToMessageId: "1" },
    original = row("1")
  const present = createHistoryPresenter(context)
  const first = present([recent, reply])
  const second = present([recent, reply, original])
  assert.equal(first[0], second[0])
  assert.notEqual(first[1], second[1])
  assert.equal(second[1].replyTo?.summary, "消息1")
  const messages = [recent, reply, { ...original, body: { type: "revoked" as const } }]
  const third = present(messages)
  assert.deepEqual(third, buildPresentedMessages({ ...context, messages }))
  assert.notEqual(third[1], second[1])
  assert.equal(third[0].canRevoke, false)
  const admin = createHistoryPresenter({
    ...context,
    conversation: { ...context.conversation, canModerateMessages: true },
  })
  assert.equal(admin(messages)[0].canRevoke, true)
})

test("滚动文字行不更新聊天页，可见图片、语音和最新消息仍按边界进出", () => {
  const rows = [
    { id: "new", body: { type: "text" } },
    { id: "a", body: { type: "image" } },
    { id: "b", body: { type: "voice" } },
    { id: "c", body: { type: "text" } },
  ] as ClientMessage[]
  const select = visibleHistoryTargets(rows),
    empty = new Set<string>()
  assert.equal(select(empty, new Set(["c"])), empty)
  const visible = select(empty, new Set(["new", "a", "c"]))
  assert.deepEqual([...visible], ["new", "a"])
  assert.equal(select(visible, new Set(["a", "new"])), visible)
  assert.deepEqual([...select(visible, new Set(["c", "b"]))], ["b"])
})

test("分页复用未变行，跨页的时间分隔随插入、撤回、时间修正和删除重新计算", () => {
  const build = createMessageListBuilder(true)
  const row = (id: string, minute: number) => ({
    id, createdAt: new Date(minute * 60_000).toISOString(), body: { type: "text", content: id },
  }) as PresentedMessage
  const a = row("a", 120), b = row("b", 59)
  const first = build([a])
  const page = build([a, b])
  assert.equal(page[0], first[0])
  assert.deepEqual(page.map(r => r.key), ["message:a", "time:b:a", "message:b"])
  const next = build([row("c", 121), a, b])
  assert.equal(next[2], page[1])
  const corrected = build([a, row("b", 60)])
  assert.deepEqual(corrected.map(r => r.key), ["message:a", "message:b"])
  const revoked = { ...a, body: { type: "revoked" as const } }
  const replaced = build([revoked, b])
  assert.notEqual(replaced[0], page[0])
  assert.equal(replaced[0].type === "message" && replaced[0].message.body.type, "revoked")
  assert.deepEqual(build([revoked]).map(r => r.key), ["message:a"])
  assert.deepEqual(build([a, row("other", 59)]).map(r => r.key), ["message:a", "time:other:a", "message:other"])
})

function fixture() {
  const slots: {
    beforeSeq?: number
    receive: (page: SDKMessagePage) => void
    fail: (e: unknown) => void
    closed: boolean
  }[] = []
  const snapshots: HistorySnapshot[] = []
  const controller = observeHistory(
    {
      watch(query, receive, fail) {
        assert.equal(query.conversationId, "room")
        const slot = { beforeSeq: query.beforeSeq, receive, fail, closed: false }
        slots.push(slot)
        return () => {
          slot.closed = true
        }
      },
    },
    "room",
    "user",
    (s) => snapshots.push(s),
  )
  return { controller, slots, snapshots, current: () => snapshots.at(-1)! }
}

test("深翻 22 页共享一个订阅，撤回、发送和补洞只刷新相关页，撤权后取消并清空", async () => {
  const listeners = new Set<(event: { name: string; data?: unknown }) => void>()
  const queries: { before?: number; local?: boolean }[] = []
  let revoked = false
  const source = historyPageSource(
    {
      subscribe(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      messages: {
        async list(query) {
          queries.push({ before: query.beforeSeq, local: query.localOnly })
          const end = query.beforeSeq ?? 1001
          const messages = Array.from({ length: 40 }, (_, i) => {
            const m = message(end - 40 + i)
            return revoked && m.seq === 325 ? { ...m, revoked_at: "2026-12-01T01:00:00Z" } : m
          })
          return { messages, hasMoreBefore: true }
        },
      },
    },
    "room",
    "group",
  )
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  const emit = (name: string, data: unknown) => {
    for (const listener of listeners) listener({ name, data })
  }
  let current!: HistorySnapshot
  let replacements = 0
  const c = observeHistory(source, "room", "user", (s) => {
    if (s.messages !== current?.messages) replacements++
    current = s
  })
  await tick()
  for (let i = 0; i < 21; i++) {
    c.older()
    await tick()
  }
  assert.equal(queries.length, 22)
  assert.equal(replacements, 22)
  assert.equal(current.messages.length, 880)
  assert.equal(listeners.size, 1)
  queries.length = 0
  revoked = true
  emit("messages.changed", { conversationId: "other", ids: ["325"] })
  for (let i = 0; i < 3; i++) emit("messages.changed", { conversationId: "room", ids: ["325"] })
  await tick()
  assert.deepEqual(queries, [{ before: 361, local: true }])
  assert.equal(current.messages.find((m) => m.seq === 325)?.body.type, "revoked")
  queries.length = 0
  emit("message.send_status_changed", { conversationId: "room" })
  emit("messages.changed", { conversationId: "room", removedSeqs: [725] })
  await tick()
  assert.deepEqual(queries, [
    { before: undefined, local: true },
    { before: 761, local: true },
  ])
  emit("members.revoked", { groupId: "group" })
  assert.equal(listeners.size, 0)
  assert.ok(current.error)
  assert.deepEqual(current.messages, [])
  c.close()
})

test("分页进行中收到补拉事件只补读一次，页面退出会中断查询，迟到回调不能发布", async () => {
  let listener!: (e: { name: string; data?: unknown }) => void
  let calls = 0,
    received = 0,
    unsubscribed = 0
  const pending = Promise.withResolvers<SDKMessagePage>()
  let signal: AbortSignal | undefined
  const source = historyPageSource(
    {
      subscribe(fn) {
        listener = fn
        return () => {
          unsubscribed++
        }
      },
      messages: {
        async list(_q, opts) {
          signal = opts?.signal
          calls++
          return calls === 1 ? { messages: [message(5)], gap: true, hasMoreBefore: true } : pending.promise
        },
      },
    },
    "room",
  )
  const stop = source.watch(
    { conversationId: "room", limit: 40 },
    () => received++,
    () => assert.fail(),
  )
  for (let i = 0; i < 3; i++)
    listener({ name: "messages.changed", data: { conversationId: "room", ids: ["3"] } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 2)
  stop()
  assert.equal(signal?.aborted, true)
  pending.resolve({ messages: [message(4)], hasMoreBefore: false })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(received, 1)
  assert.equal(unsubscribed, 1)
})

test("引用和图库等待真实分页，失败可重试，退出时结束未完成的定位", async () => {
  const { controller, slots, current } = fixture()
  slots[0].receive({ messages: [message(12)], hasMoreBefore: true })
  const before = current()
  const pending = controller.fetchOlder()
  assert.equal(current().messages, before.messages)
  assert.equal(current().outbox, before.outbox)
  const same = controller.fetchOlder()
  assert.equal(slots.length, 2)
  slots[1].fail(Error("offline"))
  assert.equal(current().messages, before.messages)
  assert.equal((await pending).isError, true)
  assert.equal((await same).isError, true)
  const retry = controller.fetchOlder()
  slots[2].receive({ messages: [message(11)], hasMoreBefore: true })
  assert.equal((await retry).isError, false)
  assert.deepEqual(
    current().messages.map((row) => row.seq),
    [12, 11],
  )
  const last = controller.fetchOlder()
  controller.close()
  assert.equal((await last).isError, true)
})

test("四类附件在发送、失败、重启重试时保留媒体类型，不拿暂存路径或伪造的文件 ID 下载", () => {
  const { slots, current, controller } = fixture()
  const messages = [
    { type: "image", width: 640, height: 480, caption: "图片说明" },
    { type: "video", name: "测试.mp4", content_type: "video/mp4", size_bytes: 123456 },
    { type: "file", name: "说明.pdf", size_bytes: 8192 },
    {
      type: "voice",
      content_type: "audio/mp4",
      duration_ms: "3200",
      size_bytes: 3600,
      transcript: "测试转写",
    },
  ].map((body, i) => ({
    ...message(0),
    id: undefined,
    localId: i + 1,
    localCreatedAt: 1700000000000 + i,
    clientMessageId: "local" + i,
    sendStatus: "pending",
    body: { ...body, source: "file:///private-source", file_id: "private-remote-id" },
    attachment: { key: "private-staging-key" },
  }))
  slots[0].receive({ messages, hasMoreBefore: false })
  const bodies = current().outbox.map((row) => row.message.body)
  assert.deepEqual(
    bodies.map((body) => body.type),
    ["voice", "file", "video", "image"],
  )
  assert.ok(current().outbox.every((row) => row.status === "sending"))
  assert.ok(
    bodies[0].type === "voice" && bodies[0].durationMS === 3200 && bodies[0].transcript === "测试转写",
  )
  assert.ok(bodies[1].type === "file" && bodies[1].sizeBytes === 8192 && bodies[1].name === "说明.pdf")
  assert.ok(bodies[2].type === "video" && bodies[2].name === "测试.mp4" && bodies[2].sizeBytes === 123456)
  assert.ok(bodies[3].type === "image" && bodies[3].width === 640 && bodies[3].height === 480)
  assert.deepEqual(collectMessageResources(current().outbox.map((row) => row.message)), [])
  assert.doesNotMatch(JSON.stringify(current()), /private-/)
  assert.deepEqual(current().messages, [])
  controller.close()
  const restored = fixture()
  for (const sendStatus of ["failed", "retrying"]) {
    restored.slots[0].receive({ messages: messages.map((m) => ({ ...m, sendStatus })), hasMoreBefore: false })
    const outbox = restored.current().outbox
    assert.deepEqual(
      outbox.map((row) => row.localId),
      [4, 3, 2, 1],
    )
    assert.deepEqual(
      outbox.map((row) => row.message.body),
      bodies,
    )
    assert.ok(outbox.every((row) => row.status === (sendStatus === "failed" ? "failed" : "sending")))
  }
  const sent = {
    ...message(9),
    client_message_id: "local1",
    body: {
      type: "video",
      file_id: "server-id",
      content_type: "video/mp4",
      size_bytes: 123456,
      name: "测试.mp4",
    },
  }
  restored.slots[0].receive({ messages: [sent, messages[1]], hasMoreBefore: false })
  assert.equal(restored.current().outbox.length, 0)
  assert.deepEqual(
    collectMessageResources(restored.current().messages).map((r) => r.fileId),
    ["server-id"],
  )
  restored.controller.close()
})

test("SDK 待发和失败只投影本人当前会话，回执消除本地气泡，不参与翻页和已读", () => {
  const { slots, current, controller } = fixture()
  const queued = {
    ...message(0),
    id: undefined,
    localId: 42,
    localCreatedAt: Date.now(),
    clientMessageId: "one",
    client_message_id: "one",
    sendStatus: "pending",
  }
  slots[0].receive({
    messages: [
      message(8),
      queued,
      { ...queued, localId: 43, sender: { type: "user", id: "another" } },
      { ...queued, localId: 44, conversation_id: "other" },
    ],
    hasMoreBefore: true,
  })
  assert.deepEqual(
    current().outbox.map((m) => [m.localId, m.status]),
    [[42, "sending"]],
  )
  assert.equal(current().olderCursor, 8)
  assert.equal(visibleReadSeq(current().messages, new Set(["local:42"])), 0)
  assert.equal(visibleReadSeq(current().messages, new Set(["8"])), 8)
  slots[0].receive({ messages: [{ ...queued, sendStatus: "failed" }], hasMoreBefore: false })
  assert.equal(current().outbox[0].status, "failed")
  assert.equal(current().olderCursor, undefined)
  slots[0].receive({ messages: [{ ...message(9), client_message_id: "one" }, queued], hasMoreBefore: true })
  assert.equal(current().outbox.length, 0)
  assert.equal(current().messages[0].seq, 9)
  controller.close()
})

test("SDK 消息按新到旧展示，新消息挤出页尾后重接游标，忽略被替换的旧页和退出后的回调", () => {
  const { controller, slots, snapshots, current } = fixture()
  slots[0].receive({ messages: [message(3), message(4)], hasMoreBefore: true })
  controller.older()
  controller.older()
  assert.equal(slots.length, 2)
  assert.equal(slots[1].beforeSeq, 3)
  slots[1].receive({ messages: [message(1), message(2), message(3)], hasMoreBefore: false })
  assert.deepEqual(
    current().messages.map((m) => m.seq),
    [4, 3, 2, 1],
  )
  slots[0].receive({ messages: [message(4), message(5)], hasMoreBefore: true })
  assert.equal(slots[1].closed, true)
  assert.equal(slots[2].beforeSeq, 4)
  slots[2].receive({ messages: [message(2), message(3)], hasMoreBefore: true })
  slots[1].receive({ messages: [], hasMoreBefore: false })
  assert.deepEqual(
    current().messages.map((m) => m.seq),
    [5, 4, 3, 2],
  )
  controller.close()
  const count = snapshots.length
  slots[0].receive({ messages: [message(7)], hasMoreBefore: false })
  assert.equal(snapshots.length, count)
  assert.ok(slots.every((s) => s.closed))
})

test("翻页失败保留首屏，撤权从所有页撤下内容；不同会话和未确认消息不展示", () => {
  const { controller, slots, current } = fixture()
  slots[0].receive({ messages: [message(4), { ...message(5), sendStatus: "pending" }], hasMoreBefore: true })
  controller.older()
  slots[1].fail({ code: "network" })
  assert.ok(current().olderError)
  assert.deepEqual(
    current().messages.map((m) => m.seq),
    [4],
  )
  controller.older()
  assert.equal(slots[2].beforeSeq, 4)
  slots[2].fail({ code: "conversation_unavailable" })
  assert.ok(current().error)
  assert.deepEqual(current().messages, [])
  assert.ok(slots.every((s) => s.closed))
  const other = fixture()
  other.slots[0].receive({
    messages: [{ ...message(1), conversation_id: "elsewhere" }],
    hasMoreBefore: false,
  })
  assert.deepEqual(other.current().messages, [])
  assert.ok(other.current().error)
  other.controller.close()
})
