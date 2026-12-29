import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import { existsSync, readFileSync } from "node:fs"
import { createChatWriter, type WriteSource } from "../src/main/sdk/chat-writer.ts"
import { mediaIndex } from "../src/main/sdk/media-index.ts"
import { displayPending } from "../src/renderer/features/chat/sdk-display-model.ts"
import type { ReadPage, ReadRoom } from "../src/shared/sdk-chat.ts"
import type { ChatDraft, DraftProjection, OutgoingRow } from "../src/shared/sdk-compose.ts"

const target = { targetId: "account", viewId: "window", requestId: "page", conversationId: "room" }
const draft = (text: string): ChatDraft => ({
  text,
  markdown: false,
  mentions: [],
  replyTarget: null,
})
function fixture(onOutbox?: (rows: OutgoingRow[]) => void) {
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
      deleteFailed: async (input: unknown) => sent.push(input),
      sendFile: async (value: unknown) => sent.push(value),
    },
    contacts: { listGroupMembers: async () => [] },
    conversations: { markRead: async (_: string, seq: number) => reads.push(seq) },
  } as unknown as WriteSource
  const assets = mediaIndex(() => live)
  const writer = createChatWriter(
    { client, focused: () => focused },
    "me",
    () => (live ? card : undefined),
    "room",
    (state) => {
      snapshot = state
    },
    undefined,
    undefined,
    onOutbox,
    assets.memberAvatars,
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
    assets,
    client,
    editor,
    submitting() {
      change({ body: null, submittingDraft: { kind: "text", body: saved } })
    },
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

test("纯网址优先于 Markdown，临时气泡和实际入队类型一致，混合内容不转换", async () => {
  const updates: OutgoingRow[][] = []
  const { writer, sent } = fixture((rows) => updates.push(rows))
  let editSeq = 0
  for (const [text, markdown, url] of [
    [" https://example.com/docs?tab=api ", false, "https://example.com/docs?tab=api"],
    ["http://example.com", true, "http://example.com/"],
    ["www.example.com/path", true, "https://www.example.com/path"],
    ["查看 https://example.com", false],
    ["https://example.com/path https://example.com", false],
    ["[链接](https://example.com)", true],
    ["file:///private", false],
    ["https://user:password@example.com", false],
  ] as const) {
    editSeq++
    const snapshotId = writer.edit({ ...target, editSeq, content: { ...draft(text), markdown } })
    const sending = writer.submit({ ...target, snapshotId, editSeq })
    const preview = displayPending(updates.at(-1)![0], "room", "me")
    await sending
    const expected = url
      ? { type: "link", url }
      : { type: markdown ? "markdown" : "text", content: text.trim() }
    assert.deepEqual(sent.at(-1), expected)
    assert.deepEqual(preview.body, url ? { ...expected, title: url } : expected)
  }
})

test("待发、重试、失败保留富消息类型，名片未确认前不推断地址，重试复用原任务", async () => {
  const { writer, page, tries } = fixture()
  const url = "https://example.com/docs?tab=api"
  const bodies = [
    { type: "link", url } as const,
    { type: "markdown", content: "**原文**" } as const,
    { type: "card", title: "资料", description: "摘要", url } as const,
    { type: "entity_card", entityType: "task", entityId: randomUUID() } as const,
    {
      type: "choice" as const,
      content: "**日期**",
      contentType: "markdown" as const,
      selection: "single" as const,
      options: [
        { id: "a", label: "甲" },
        { id: "b", label: "乙" },
      ],
    },
    {
      type: "chart" as const,
      chartType: "pie" as const,
      title: "统计",
      description: "合成",
      data: {
        items: [
          { name: "甲", value: 1 },
          { name: "乙", value: 2 },
        ],
      },
    },
  ]
  for (const status of ["pending", "retrying", "failed"] as const) {
    const items = bodies.map((parsedBody, i) => ({
      conversationId: "room",
      conversation_id: "room",
      localId: i + 1,
      localCreatedAt: 100,
      sender: { type: "user", id: "me" },
      clientMessageId: "c" + i,
      sendStatus: status,
      parsedBody,
    }))
    writer.update(page, items)
    const projected = writer.outbox()!.map((row) => displayPending(row, "room", "me"))
    assert.deepEqual(
      projected.map((m) => m.body.type),
      ["link", "markdown", "card", "card", "choice", "chart"],
    )
    assert.deepEqual(projected[0].body, { type: "link", title: url, url })
    assert.deepEqual(projected[4].body, bodies[4])
    assert.equal(projected[3].body.type === "card" && projected[3].body.url, "")
    assert.equal(projected[3].deliveryStatus, status === "failed" ? "failed" : "sending")
  }
  await writer.retry({ ...target, localId: 1, clientMessageId: "c0" })
  assert.deepEqual(tries, [1])
})

test("投票、图表和贴图只在入队成功后消费引用，原文被撤回时保留草稿", async () => {
  const { writer, client, page, snapshot } = fixture()
  const id = randomUUID()
  page.messages[0].id = id
  const calls: { replyToMessageId?: string }[] = []
  let revoked = false,
    reject = false
  client.messages.get = async () => ({
    id,
    sendStatus: "sent",
    localId: 1,
    conversationId: "room",
    conversation_id: "room",
    seq: 3,
    revoked,
  })
  const send = async (value: { replyToMessageId?: string }) => {
    if (reject) throw Error("storage")
    calls.push(value)
    return {} as never
  }
  client.messages.send = client.messages.sendSticker = send
  const initial = { ...draft("未发文字"), markdown: true, replyTarget: { id } }
  const sticker = () => writer.sendSticker(snapshot().snapshotId, "builtin:0001", () => {})
  let editSeq = 0
  for (const run of [
    () =>
      writer.rich({
        ...target,
        snapshotId: snapshot().snapshotId,
        body: {
          type: "choice",
          contentType: "markdown",
          selection: "multiple",
          content: "**题目**",
          options: [
            { id: "a", label: "甲" },
            { id: "b", label: "乙" },
          ],
        },
      }),
    () =>
      writer.rich({
        ...target,
        snapshotId: snapshot().snapshotId,
        body: {
          type: "chart",
          chartType: "pie",
          title: "合成",
          description: "统计",
          data: {
            items: [
              { name: "甲", value: 1 },
              { name: "乙", value: 2 },
            ],
          },
        },
      }),
    sticker,
  ]) {
    writer.edit({ ...target, editSeq: ++editSeq, content: initial })
    await run()
    assert.equal(calls.at(-1)?.replyToMessageId, id)
    assert.deepEqual(snapshot().content, { ...initial, replyTarget: null })
  }
  writer.edit({ ...target, editSeq: ++editSeq, content: initial })
  reject = true
  await assert.rejects(sticker(), /storage/)
  assert.deepEqual(snapshot().content, initial)
  revoked = true
  await assert.rejects(sticker(), { code: "message_unavailable" })
  assert.deepEqual(snapshot().content, initial)
  assert.equal(calls.length, 3)
})

test("发送立即显示，窗口回读前连发同文不合并，确认和失败逐条接管", async () => {
  const updates: OutgoingRow[][] = []
  const { writer, editor, page, submitting } = fixture((rows) => updates.push(rows))
  const pending = (n: number) => ({
    conversationId: "room",
    conversation_id: "room",
    localId: n,
    localCreatedAt: n,
    sender: { type: "user", id: "me" },
    clientMessageId: "key" + n,
    sendStatus: "pending" as const,
    draftConsumed: true,
    parsedBody: { type: "text" as const, content: "相同文字" },
  })
  for (const editSeq of [1, 2]) {
    let release!: () => void
    editor.send = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    const snapshotId = writer.edit({ ...target, editSeq, content: draft("相同文字") })
    const sending = writer.submit({ ...target, editSeq, snapshotId })
    submitting()
    const preview = updates.at(-1)!
    assert.equal(preview.length, editSeq)
    assert.equal(preview.at(-1)?.text, "相同文字")
    assert.equal(preview.at(-1)?.status, "pending")
    assert.equal(page.outbox?.length, 0)
    writer.onQueued({ ...pending(editSeq), conversationId: "other" })
    writer.onQueued({ ...pending(editSeq), draftConsumed: false })
    assert.equal(updates.at(-1), preview)
    assert.deepEqual(writer.outbox(), preview)
    writer.onQueued(pending(editSeq))
    release()
    await sending
    writer.update(page, [])
    assert.equal(writer.outbox()?.length, editSeq)
  }
  assert.deepEqual(
    writer.outbox()?.map((r) => r.clientMessageId),
    ["key1", "key2"],
  )
  writer.update(page, [pending(1), pending(2)])
  assert.equal(writer.outbox()?.length, 2)
  writer.update(page, [
    {
      sendStatus: "sent",
      id: "m4",
      seq: 4,
      localId: 1,
      conversationId: "room",
      conversation_id: "room",
      clientMessageId: "key1",
    },
    { ...pending(2), sendStatus: "failed" },
  ])
  assert.deepEqual(
    writer.outbox()?.map((r) => [r.clientMessageId, r.status]),
    [["key2", "failed"]],
  )
})

test("入队被拒撤下临时气泡，历史页不插入待发消息", async () => {
  const updates: OutgoingRow[][] = []
  const { writer, editor, page } = fixture((rows) => updates.push(rows))
  editor.send = async () => {
    throw Error("storage")
  }
  const snapshotId = writer.edit({ ...target, editSeq: 1, content: draft("未受理") })
  const send = () => writer.submit({ ...target, editSeq: 1, snapshotId })
  await assert.rejects(send(), /storage/)
  assert.deepEqual(
    updates.map((rows) => rows.length),
    [1, 0],
  )
  writer.update(page, [], false)
  await assert.rejects(send(), /storage/)
  assert.equal(updates.length, 2)
})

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
test("定位和历史页按会话标已读，但不能借输入权限重试旧队列", async () => {
  const { writer, page, reads, tries } = fixture()
  writer.update(page, [], false)
  const snapshotId = writer.edit({ ...target, editSeq: 1, content: draft("历史草稿") })
  assert.ok(snapshotId)
  await writer.read({ ...target, seq: 3 })
  assert.deepEqual(reads, [3])
  await assert.rejects(writer.retry({ ...target, localId: 1, clientMessageId: "unknown" }))
  assert.deepEqual(tries, [])
})
test("失焦时按当前会话的新序号标已读，不等消息同步、末条渲染或滚动到底", async () => {
  const { writer, page, card, reads, blur } = fixture()
  blur()
  page.gap = true
  page.checkingGap = true
  card.lastSeq = 4
  await writer.read({ ...target, seq: 4 })
  card.lastRead = 4
  card.lastSeq = 5
  writer.update({ ...page, after: true, messages: [] }, [], false)
  await writer.read({ ...target, seq: 5 })
  assert.deepEqual(reads, [4, 5])
})
test("已读拒绝其他会话、伪造和过期序号，失权或离页后不再上报", async () => {
  const { writer, card, reads, expire } = fixture()
  const read = (seq = 3) => writer.read({ ...target, seq })
  await writer.read({ ...target, conversationId: "other", seq: 3 })
  await read(12)
  await read(2)
  card.floor = 4
  await read()
  card.floor = 1
  card.canRead = false
  await read()
  card.canRead = true
  card.lastRead = 3
  await read()
  card.lastSeq = 4
  expire()
  await read(4)
  assert.deepEqual(reads, [])
})
test("相同已读请求在途时去重，连续收信仍能上报更新序号", async () => {
  const { writer, client, card, reads } = fixture()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  client.conversations.markRead = async (id, seq) => {
    assert.equal(id, target.conversationId)
    reads.push(seq)
    if (seq === 3) await gate
    return { lastReadSeq: seq, pending: true }
  }
  const first = writer.read({ ...target, seq: 3 })
  await writer.read({ ...target, seq: 3 })
  card.lastSeq = 4
  await writer.read({ ...target, seq: 4 })
  release()
  await first
  assert.deepEqual(reads, [3, 4])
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
test("提及头像只授权当前群成员，不写入草稿，翻页保留，换名单、禁言和关闭后收回", async () => {
  const { writer, contacts, assets, snapshot, page } = fixture()
  const user = { type: "user" as const, role: "member" as const, id: randomUUID(), name: "小林" }
  const app = { ...user, type: "app" as const, id: randomUUID(), name: "助手" }
  contacts.listGroupMembers = async () => [user, app]
  const [all, member, bot] = await writer.members()
  assert.equal(all.avatarKey, undefined)
  const key = member.avatarKey!,
    appKey = bot.avatarKey!
  assert.throws(() => assets.find(user.id))
  assert.deepEqual(assets.find(key).source, { type: "avatar", kind: "user", id: user.id })
  assert.deepEqual(assets.find(appKey).source, { type: "avatar", kind: "app", id: app.id })
  const content = { ...draft("@小林 "), mentions: [{ ...member, start: 0, end: 3 }] }
  writer.edit({ ...target, editSeq: 1, content })
  assert.ok(!JSON.stringify(snapshot().content).includes(key))
  assets.page(page, [], "me", "room")
  const held = assets.find(key)
  contacts.listGroupMembers = async () => [app]
  assert.equal((await writer.members())[1].avatarKey, appKey)
  assert.equal(held.controller.signal.aborted, true)
  assert.throws(() => assets.find(key))
  writer.cancelSelections()
  assert.throws(() => assets.find(appKey))
  const renewed = (await writer.members())[1].avatarKey!
  assert.notEqual(renewed, appKey)
  writer.close()
  assert.throws(() => assets.find(renewed))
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
  const { writer, contacts, assets } = fixture()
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
  const key = (await writer.members())[1].avatarKey!
  release([old])
  assert.deepEqual(await first, [])
  assert.equal(assets.find(key).source.type, "avatar")
  assert.equal(writer.label(old.id), undefined)
  assert.equal(writer.label(current.id), current.name)
  assert.equal(
    writer.invalidateMembers({ name: "group.changed", data: { groupId: "other", left: false } }),
    false,
  )
  const second = delayed()
  writer.invalidateMembers({ name: "members.revoked", data: { groupId: "room" } })
  assert.throws(() => assets.find(key))
  release([old])
  assert.deepEqual(await second, [])
  assert.equal(writer.label(current.id), undefined)
  assert.deepEqual(await writer.members(), [])
})
test("文字按提及展开后的码点计数，超限不入队、保留草稿，五千个表情可发送", async () => {
  const updates: OutgoingRow[][] = []
  const { writer, sent, snapshot } = fixture((rows) => updates.push(rows))
  const [all] = await writer.members()
  const content = {
    ...draft("@所有人" + "甲".repeat(4994)),
    markdown: true,
    mentions: [{ ...all, start: 0, end: 4 }],
  }
  const key = writer.edit({ ...target, editSeq: 1, content })
  await assert.rejects(writer.submit({ ...target, editSeq: 1, snapshotId: key }), /5000/)
  assert.equal(snapshot().content.text, content.text)
  assert.deepEqual(updates, [])
  assert.deepEqual(sent, [])
  const text = "🙂".repeat(5000)
  const snapshotId = writer.edit({ ...target, editSeq: 2, content: draft(text) })
  await writer.submit({ ...target, editSeq: 2, snapshotId })
  assert.deepEqual(sent, [{ type: "text", content: text }])
})

test("旧图必须读取授权副本，转换中撤权不投递；合规图片直接沿用原键", async () => {
  const { writer, client, page, tries, expire } = fixture()
  const args = { ...target, localId: 7, clientMessageId: "k" }
  const image = {
    localId: 7,
    clientMessageId: "k",
    localCreatedAt: 1,
    sendStatus: "failed" as const,
    conversationId: "room",
    conversation_id: "room",
    sender: { type: "user", id: "me" },
    parsedBody: { type: "image" as const, sizeBytes: 12, contentType: "image/jpeg" },
    attachmentRef: { type: "pending" as const, localId: 7 },
  }
  const webp = Buffer.from(
    "UklGRjAAAABXRUJQVlA4ICQAAABQAQCdASoQABAAAUAmJQBOgCgAAP7wxAvih5rewdyYxYeGUAA=",
    "base64",
  )
  const jpeg = Buffer.from([255, 216, 255, 192, 0, 8, 8, 0, 16, 0, 16, 1])
  let bytes = jpeg,
    released = 0,
    converted = 0,
    staged = ""
  client.attachments = {
    acquire: async (ref: unknown) => {
      assert.deepEqual(ref, image.attachmentRef)
      return {
        sizeBytes: bytes.length,
        release: async () => {
          released++
        },
      }
    },
  } as unknown as WriteSource["attachments"]
  const resources = {
    openStream: async () => ({ stream: Readable.from([bytes]) }),
  } as unknown as NonNullable<Parameters<typeof writer.retry>[1]>["resources"]
  const encode = async (input: Buffer, mime: string) => {
    assert.deepEqual(input, jpeg)
    assert.equal(mime, "image/jpeg")
    converted++
    return Uint8Array.from(webp).buffer
  }
  client.messages.retryImage = async ({ source, ...keys }) => {
    assert.deepEqual(keys, { localId: 7, clientMessageId: "k", conversationId: "room" })
    assert.ok(typeof source === "string")
    staged = source
    assert.deepEqual(readFileSync(source), webp)
    return { ...image, sendStatus: "pending" as const }
  }
  writer.update(page, [image])
  await assert.rejects(writer.retry({ ...args, clientMessageId: "wrong" }, { resources, encode }))
  await assert.rejects(
    writer.retry(args, { resources, encode: async () => new ArrayBuffer(0) }),
    /无法处理/,
  )
  assert.equal(staged, "")
  await writer.retry(args, { resources, encode })
  assert.ok(staged && !existsSync(staged))
  bytes = webp
  writer.update(page, [image])
  await writer.retry(args, { resources, encode })
  assert.equal(converted, 1)
  bytes = jpeg
  writer.update(page, [image])
  staged = ""
  await assert.rejects(
    writer.retry(args, {
      resources,
      encode: async (...a) => {
        expire()
        return encode(...a)
      },
    }),
  )
  assert.equal(staged, "")
  assert.deepEqual(tries, [7])
  assert.equal(released, 4)
})

test("本机删除校验当前失败行并与重试互斥，错误信息不泄漏原始路径", async () => {
  const { writer, page, sent } = fixture()
  const row = {
    sendStatus: "failed" as const,
    localCreatedAt: 1,
    localId: 7,
    clientMessageId: "k",
    conversationId: "room",
    conversation_id: "room",
    sender: { type: "user", id: "me" },
    parsedBody: { type: "text" as const, content: "消息" },
    error: "/tmp/private",
  }
  const args = { ...target, localId: 7, clientMessageId: "k" }
  writer.update(page, [row])
  assert.doesNotMatch(page.outbox![0].reason!, /private/)
  await assert.rejects(writer.deleteFailed({ ...args, clientMessageId: "wrong" }))
  await assert.rejects(writer.deleteFailed({ ...args, conversationId: "other" }))
  const deleting = writer.deleteFailed(args)
  await assert.rejects(writer.retry(args))
  await deleting
  await assert.rejects(writer.deleteFailed(args))
  assert.deepEqual(sent, [{ conversationId: "room", localId: 7, clientMessageId: "k" }])
  assert.deepEqual(writer.outbox(), [])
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
