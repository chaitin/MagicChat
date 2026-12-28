import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createChatWriter, type WriteSource } from "../src/main/sdk/chat-writer.ts"
import type { ReadPage, ReadRoom } from "../src/shared/sdk-chat.ts"
import type { ChatDraft, DraftProjection } from "../src/shared/sdk-compose.ts"

const target = { targetId: "account", viewId: "window", requestId: "page", conversationId: "room" }
const draft = (text: string): ChatDraft => ({
  text,
  markdown: false,
  mentions: [],
  replyTarget: null,
})
function fixture() {
  let focused = true,
    live = true
  const card = {
    id: "room",
    canSend: true,
    canRead: true,
    lastRead: 1,
    lastSeq: 3,
    floor: 1,
  } as ReadRoom
  const reads: number[] = [],
    tries: number[] = [],
    sent: unknown[] = []
  let change!: (value: object) => void, snapshot!: DraftProjection
  let saved: object | null = null
  const editor = {
    current: () => ({ body: saved }),
    ready: Promise.resolve(),
    close: async () => {},
    watch(fn: typeof change) {
      change = fn
      fn({ body: null })
      return () => {}
    },
    update(body: object) {
      saved = body
      change({ body })
    },
    async send(state: { body: object }, compose: (b: object) => unknown) {
      sent.push(compose(state.body))
    },
    async resolveReview() {
      change({ body: { text: "" } })
    },
    async sendOther(_kind: string, dispatch: () => Promise<unknown>) {
      return dispatch()
    },
  }
  const client = {
    drafts: { bind: () => editor },
    messages: {
      retry: async (n: number) => tries.push(n),
      sendFile: async (value: unknown) => sent.push(value),
    },
    contacts: { listGroupMembers: async () => [] },
    conversations: { markRead: async (_: string, seq: number) => reads.push(seq) },
  } as unknown as WriteSource
  const writer = createChatWriter(
    { client, focused: () => focused },
    "me",
    () => (live ? card : undefined),
    "room",
    (state) => {
      snapshot = state
    },
  )
  writer.attach()
  const page: ReadPage = {
    before: true,
    after: false,
    gap: false,
    messages: [
      { id: "m", seq: 3, mine: false, text: "收到", author: "甲", time: "", kind: "text" },
    ],
  }
  writer.update(page, [])
  return {
    writer,
    contacts: client.contacts,
    reads,
    tries,
    sent,
    page,
    card,
    snapshot: () => snapshot,
    restoreReview() {
      change({ body: { text: "" }, pendingReview: { kind: "media", body: { text: "" } } })
    },
    blur() {
      focused = false
    },
    expire() {
      live = false
    },
  }
}

test("原图片说明的提及也要核对当前群名单，离群成员不能随附件发送", async () => {
  const { writer, snapshot, sent } = fixture()
  await assert.rejects(
    writer.sendMedia(
      snapshot().snapshotId,
      {
        kind: "image",
        name: "合成图片",
        source: "sample",
        contentType: "image/png",
        caption: "{(@user/" + randomUUID() + ")}",
      },
      async () => {},
    ),
    { code: "mention_unavailable" },
  )
  assert.equal(sent.length, 0)
})
test("冷启动核对空媒体草稿后能立即发下一份附件，IPC 仍拒绝缺字段草稿", async () => {
  const { writer, snapshot, sent, restoreReview } = fixture()
  restoreReview()
  await writer.resolve({ ...target, reviewId: snapshot().review!.id, restore: false })
  assert.deepEqual(snapshot().content, draft(""))
  assert.throws(() => writer.edit({ ...target, editSeq: 1, content: { text: "" } as ChatDraft }), {
    code: "invalid_draft",
  })
  await writer.sendMedia(
    snapshot().snapshotId,
    { kind: "file", source: "synthetic", name: "样本", contentType: "application/octet-stream" },
    async () => {},
  )
  assert.equal(sent.length, 1)
})
test("历史引用只接受当前页与有效草稿，保留已编辑内容，不提交也不标读", () => {
  const { writer, card, page, snapshot, sent, reads, restoreReview } = fixture()
  const messageId = randomUUID()
  const item = page.messages[0]
  item.id = messageId
  item.details = {
    canForward: true,
    canReact: true,
    canStartTopic: true,
    canRevoke: false,
    reactions: [],
  }
  const before = snapshot().snapshotId
  const snapshotId = writer.edit({ ...target, editSeq: 1, content: draft("下一句") })
  const input = { ...target, messageId, snapshotId }
  assert.throws(() => writer.quote({ ...input, snapshotId: before }))
  assert.throws(() => writer.quote({ ...input, messageId: randomUUID() }))
  card.floor = 4
  assert.throws(() => writer.quote(input))
  card.floor = 1
  writer.quote(input)
  assert.deepEqual(snapshot().content, { ...draft("下一句"), replyTarget: { id: messageId } })
  restoreReview()
  assert.throws(() => writer.quote({ ...input, snapshotId: snapshot().snapshotId }))
  assert.deepEqual(sent, [])
  assert.deepEqual(reads, [])
})
test("定位命中会话末尾也不能借输入权限标已读或重试旧队列", async () => {
  const { writer, page, reads, tries } = fixture()
  writer.update(page, [], false)
  const snapshotId = writer.edit({ ...target, editSeq: 1, content: draft("历史草稿") })
  assert.ok(snapshotId)
  await writer.read({ ...target, seq: 3 })
  assert.deepEqual(reads, [])
  await assert.rejects(writer.retry({ ...target, localId: 1, clientMessageId: "unknown" }))
  assert.deepEqual(tries, [])
})
test("只有前台已展示的最新确认行可推进已读，不跨缺口或历史页，不接受伪造序号", async () => {
  const { writer, page, card, reads, blur } = fixture()
  const read = (seq = 3) => writer.read({ ...target, seq })
  await read(12)
  page.gap = true
  await read()
  page.gap = false
  page.after = true
  await read()
  page.after = false
  card.lastSeq = 4
  await read()
  card.lastSeq = 3
  card.canRead = false
  await read()
  card.canRead = true
  assert.deepEqual(reads, [])
  await read()
  blur()
  await read()
  assert.deepEqual(reads, [3])
})
test("过期快照不能发送；合法提及在主进程按保存的 Markdown 草稿编码，失权后拒绝编辑", async () => {
  const { writer, sent, expire } = fixture()
  const old = writer.edit({ ...target, editSeq: 1, content: draft("旧稿") })
  const [all] = await writer.members()
  const content = {
    ...draft("@所有人 新稿"),
    markdown: true,
    mentions: [{ ...all, start: 0, end: 4 }],
  }
  const now = writer.edit({ ...target, editSeq: 2, content })
  assert.throws(() => writer.edit({ ...target, editSeq: 1, content }), { code: "draft_changed" })
  await assert.rejects(writer.submit({ ...target, editSeq: 2, snapshotId: old }), {
    code: "draft_changed",
  })
  await writer.submit({ ...target, editSeq: 2, snapshotId: now })
  assert.deepEqual(sent, [{ type: "markdown", content: "{(@user/all)} 新稿" }])
  expire()
  assert.throws(() => writer.edit({ ...target, editSeq: 3, content }), { code: "draft_changed" })
})
test("刷新提及候选替换旧名单，已离群的提及不再入队，保留原草稿供修改", async () => {
  const { writer, contacts, snapshot, sent } = fixture()
  const id = randomUUID()
  contacts.listGroupMembers = async () => [{ type: "user", id, name: "成员", role: "member" }]
  const member = (await writer.members()).find((m) => m.id === id)!
  const content = { ...draft("@成员 你好"), mentions: [{ ...member, start: 0, end: 3 }] }
  const snapshotId = writer.edit({ ...target, editSeq: 1, content })
  contacts.listGroupMembers = async () => []
  assert.deepEqual(
    (await writer.members()).map((m) => m.id),
    ["all"],
  )
  assert.equal(writer.label(id), undefined)
  await assert.rejects(writer.submit({ ...target, editSeq: 1, snapshotId }), {
    code: "mention_unavailable",
  })
  assert.equal(snapshot().content.text, content.text)
  assert.deepEqual(sent, [])
  writer.edit({ ...target, editSeq: 2, content: draft("你好") })
  assert.throws(() => writer.edit({ ...target, editSeq: 3, content }), { code: "invalid_draft" })
})
test("新名单先返回以及群成员权限撤销时，迟到的旧名单都不会重新进入候选", async () => {
  const { writer, contacts } = fixture()
  const old = { type: "user" as const, role: "member" as const, id: randomUUID(), name: "旧成员" }
  const current = { ...old, id: randomUUID(), name: "新成员" }
  let release!: (rows: (typeof old)[]) => void
  const delayed = () => {
    contacts.listGroupMembers = () =>
      new Promise((resolve) => {
        release = resolve
      })
    return writer.members()
  }
  const first = delayed()
  contacts.listGroupMembers = async () => [current]
  await writer.members()
  release([old])
  assert.deepEqual(await first, [])
  assert.equal(writer.label(old.id), undefined)
  assert.equal(writer.label(current.id), current.name)
  assert.equal(
    writer.invalidateMembers({ name: "group.changed", data: { groupId: "other", left: false } }),
    false,
  )
  const second = delayed()
  writer.invalidateMembers({ name: "members.revoked", data: { groupId: "room" } })
  release([old])
  assert.deepEqual(await second, [])
  assert.equal(writer.label(current.id), undefined)
  assert.deepEqual(await writer.members(), [])
})
test("只重试本人在本会话可见的失败任务，同键的确认记录优先于待发副本", async () => {
  const { writer, tries, page } = fixture()
  const row = {
    sendStatus: "failed" as const,
    conversationId: "room",
    conversation_id: "room",
    sender: { type: "user", id: "me" },
    localCreatedAt: 1,
    localId: 7,
    clientMessageId: "k",
    parsedBody: { type: "text" as const, content: "失败" },
  }
  writer.update(page, [
    row,
    { ...row, localId: 8, conversation_id: "other" },
    { ...row, localId: 9, sender: { type: "user", id: "other" } },
  ])
  assert.deepEqual(
    page.outbox?.map((m) => m.localId),
    [7],
  )
  const retry = (key: string) => writer.retry({ ...target, localId: 7, clientMessageId: key })
  await assert.rejects(retry("wrong"))
  await retry("k")
  await assert.rejects(retry("k"))
  assert.deepEqual(tries, [7])
  writer.update(page, [
    row,
    {
      sendStatus: "sent",
      id: "m",
      seq: 4,
      localId: 7,
      conversationId: "room",
      conversation_id: "room",
      clientMessageId: "k",
    },
  ])
  assert.deepEqual(page.outbox, [])
})
