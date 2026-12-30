import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import { createMediaStore } from "../src/main/sdk/media-store.ts"
import { mediaIndex, type Asset, type MediaSource } from "../src/main/sdk/media-index.ts"
import type { ReadPage } from "../src/shared/sdk-chat.ts"

const source = Buffer.from("0123456789")
function fixture() {
  const released: string[] = []
  const remote = randomUUID()
  const input = { targetId: "account", viewId: "page", requestId: randomUUID(), key: "media" }
  const file = () => ({
    sizeBytes: source.length,
    localUri: "file:///private",
    release: async () => {
      released.push(remote)
    },
  })
  const client = {
    attachments: { acquire: async () => file(), cancel: async () => true },
  } as unknown as MediaSource
  const asset: Asset = {
    item: { key: input.key, name: "测试", kind: "video" },
    controller: new AbortController(),
    source: { type: "remote", fileId: remote },
    mime: "video/webm",
    identity: "video",
  }
  const store = createMediaStore({
    openStream: async (_: unknown, { start = 0, end = 9 }: { start?: number; end?: number }) => ({
      stream: Readable.from([source.subarray(start, end + 1)]),
    }),
  } as unknown as Parameters<typeof createMediaStore>[0])
  const read = (
    token: string,
    range?: string,
    method = "GET",
    audience: "chat" | "preview" = "chat",
  ) =>
    store.respond(
      new Request("jiying-media://sdk/" + token, {
        method,
        headers: range ? { Range: range } : {},
      }),
      audience,
    )
  return { input, asset, store, read, released, client, file }
}

test("拖动和尾段读取包含末字节；HEAD 不发正文，越界和多段均为 416", async () => {
  const { input, asset, store, read, client } = fixture()
  const { token } = await store.acquire(client, asset, input, "chat")
  const partial = await read(token, "bytes=3-7")
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get("Content-Range"), "bytes 3-7/10")
  assert.equal(await partial.text(), "34567")
  assert.equal(await (await read(token, "bytes=-1")).text(), "9")
  const head = await read(token, "bytes=8-2345", "HEAD")
  assert.equal(head.headers.get("content-length"), "2")
  assert.equal(await head.text(), "")
  for (const range of ["bytes=10-", "bytes=-0", "bytes=2-3,5-6"]) {
    const response = await read(token, range)
    assert.equal(response.status, 416)
    assert.equal(response.headers.get("Content-Range"), "bytes */10")
  }
  assert.equal((await read(token, undefined, "POST")).status, 404)
  await store.close()
})
test("跨窗、旧视图和撤回后无法复用 URL，重复取消只释放一次", async () => {
  const { store, client, input, asset, read, released } = fixture()
  const chat = await store.acquire(client, asset, input, "chat")
  const preview = await store.acquire(
    client,
    asset,
    { ...input, requestId: randomUUID() },
    "preview",
  )
  assert.notEqual(chat.token, preview.token)
  assert.equal((await read(preview.token)).status, 404)
  assert.equal((await read(chat.token, undefined, "GET", "preview")).status, 404)
  store.release({ ...input, viewId: "other" })
  assert.equal(released.length, 0)
  store.release(input)
  store.release(input)
  assert.equal(released.length, 1)
  assert.equal((await read(chat.token)).status, 404)
  asset.controller.abort()
  assert.equal(released.length, 2)
  assert.equal((await read(preview.token, "bytes=0-", "GET", "preview")).status, 404)
  await store.close()
  assert.equal(released.length, 2)
})
test("取消正在获取的下载后，即使 SDK 迟到仍归还原始句柄", async () => {
  const { store, client, input, asset, released, file } = fixture()
  let finish!: (f: ReturnType<typeof file>) => void
  const delayed = new Promise<ReturnType<typeof file>>((resolve) => {
    finish = resolve
  })
  client.attachments.acquire = (() => delayed) as unknown as MediaSource["attachments"]["acquire"]
  let cancels = 0
  client.attachments.cancel = async () => {
    cancels++
    return true
  }
  const waiting = store.acquire(client, asset, input, "chat")
  const other = store.acquire(client, asset, { ...input, requestId: randomUUID() }, "preview")
  store.release(input)
  assert.equal(cancels, 0)
  asset.controller.abort()
  assert.equal(cancels, 1)
  finish(file())
  await Promise.all([assert.rejects(waiting), assert.rejects(other)])
  assert.equal(released.length, 2)
})
test("重新打开图片时不继承前一次已取消的下载，主动取消和真实错误不重试", async () => {
  const { store, client, input, asset, file, released } = fixture()
  asset.item.kind = "image"
  asset.mime = ""
  const image = createMediaStore({
    openStream: async () => ({ stream: Readable.from([Buffer.from("89504e470d0a1a0a", "hex")]) }),
  } as unknown as Parameters<typeof createMediaStore>[0])
  let attempts = 0
  client.attachments.acquire = (async () => {
    if (++attempts === 1) throw { code: "cancelled" }
    return file()
  }) as unknown as MediaSource["attachments"]["acquire"]
  const lease = await image.acquire(client, asset, input, "chat")
  assert.equal(asset.mime, "image/png")
  assert.equal(attempts, 2)
  lease.release()
  assert.equal(released.length, 1)
  attempts = 0
  client.attachments.acquire = async () => {
    attempts++
    throw { code: "cancelled" }
  }
  await assert.rejects(image.acquire(client, asset, input, "chat"), { code: "cancelled" })
  assert.equal(attempts, 2, "连续取消不能循环下载")
  for (const code of ["network", "forbidden", "cancelled"]) {
    attempts = 0
    client.attachments.acquire = async () => {
      attempts++
      if (code === "cancelled") store.release(input)
      throw { code }
    }
    await assert.rejects(store.acquire(client, asset, input, "chat"), { code })
    assert.equal(attempts, 1)
  }
  await image.close()
  await store.close()
})

test("聊天头像按本页发送人签发，不依赖通讯录；跨会话、失权和离页不能取图", () => {
  const index = mediaIndex(() => true)
  const senderId = randomUUID()
  const message = (seq: number, senderType: "user" | "app" = "user") => ({
    id: "m" + seq,
    seq,
    senderId,
    senderType,
    kind: "text" as const,
    mine: false,
    time: "",
    text: "正文",
    author: "成员",
  })
  const view: ReadPage = {
    messages: [message(1), message(2), message(3, "app"), message(4), message(5)],
    gap: false,
    before: false,
    after: false,
  }
  const rows = view.messages.map((m) => ({
    ...m,
    localId: m.seq,
    conversationId: "c",
    conversation_id: m.seq === 4 ? "other" : "c",
    sendStatus: "sent" as const,
    revoked: m.seq === 5,
  }))
  index.page(view, rows, "me", "c")
  const [user, other, app, mismatch, stale] = view.messages
  const key = user.senderAvatarKey!
  assert.ok(key && key !== senderId)
  assert.equal(other.senderAvatarKey, key)
  assert.notEqual(app.senderAvatarKey, key)
  assert.equal(mismatch.senderAvatarKey, undefined)
  assert.equal(stale.senderAvatarKey, undefined, "撤回状态不一致时不使用旧投影")
  assert.deepEqual(index.find(key).source, { type: "avatar", kind: "user", id: senderId })
  assert.deepEqual(index.find(app.senderAvatarKey!).source, {
    type: "avatar",
    kind: "app",
    id: senderId,
  })
  assert.throws(() => index.find(senderId))
  const held = index.find(key)
  index.page({ ...view, messages: [other] }, [rows[1]], "me", "c")
  assert.equal(index.find(key), held)
  assert.throws(() => index.find(app.senderAvatarKey!))
  index.clearPage()
  assert.equal(held.controller.signal.aborted, true)
  assert.throws(() => index.find(key))
})

test("当前页仅剩撤回消息时保留用户和应用头像，旧附件立即失效，离页收回头像", () => {
  for (const senderType of ["user", "app"] as const) {
    const index = mediaIndex(() => true)
    const senderId = randomUUID(),
      fileId = randomUUID()
    const message = { id: "m", seq: 1, senderType, senderId, mine: false, author: "成员", time: "" }
    const row = {
      ...message,
      localId: 1,
      conversationId: "c",
      conversation_id: "c",
      sendStatus: "sent" as const,
      attachmentRef: { type: "remote" as const, fileId },
      parsedBody: { type: "file" as const, fileId, name: "文档", sizeBytes: 10 },
    }
    const view: ReadPage = {
      before: false,
      after: false,
      gap: false,
      messages: [{ ...message, kind: "summary", text: "[文件]" }],
    }
    index.page(view, [row], "me", "c")
    const avatar = view.messages[0].senderAvatarKey!
    const file = view.messages[0].media!.key
    view.messages = [{ ...message, kind: "revoked", text: "消息已撤回" }]
    index.page(view, [{ ...row, revokedAt: 0 }], "me", "c")
    assert.equal(view.messages[0].senderAvatarKey, avatar)
    assert.deepEqual(index.find(avatar).source, { type: "avatar", kind: senderType, id: senderId })
    assert.equal(view.messages[0].media, undefined)
    assert.throws(() => index.find(file))
    index.clearPage()
    assert.throws(() => index.find(avatar))
  }
})

test("合并转发按父消息与层级签发媒体键，不泄露原始资源，撤回后独立预览同步失效", async () => {
  const { store, client, input, read, released } = fixture()
  const index = mediaIndex(() => true),
    fileId = randomUUID()
  const page = () => ({ messages: [{ id: "p", kind: "summary", seq: 8 }] }) as ReadPage
  const entry = (body: unknown) => ({
    senderName: "合成成员",
    sentAt: "2026-01-01",
    summary: "不可透传",
    body,
  })
  const image = entry({
    type: "video",
    fileId,
    contentType: "video/webm",
    name: "视频",
    sizeBytes: 10,
  })
  const items = [
    entry({ type: "forward_bundle", itemCount: 1, items: [image] }),
    image,
    entry({ type: "card", title: "资料", description: "合成", url: "file:///private" }),
    entry({ type: "markdown", content: "**测试**" }),
  ]
  const row = {
    sendStatus: "sent",
    conversationId: "c",
    conversation_id: "c",
    id: "p",
    seq: 8,
    parsedBody: { type: "forward_bundle", itemCount: items.length, items },
  }
  for (const invalid of [
    { ...row, conversationId: "x" },
    { ...row, seq: 9 },
    { ...row, revoked: true },
    { ...row, sendStatus: "pending" },
  ]) {
    const result = page()
    index.page(result, [invalid as never], "me", "c")
    assert.equal(result.messages[0].bundle, undefined)
  }
  const first = page()
  index.page(first, [row as never], "me", "c")
  const bundle = first.messages[0].bundle!
  const key = bundle[0].bundle![0].media!.key,
    second = bundle[1].media!.key
  assert.notEqual(key, second)
  assert.deepEqual(index.keysForFile(fileId), [key, second])
  assert.equal(bundle[3].kind, "markdown")
  for (const secret of [fileId, "file:///private", "不可透传"])
    assert.ok(!JSON.stringify(first).includes(secret))
  assert.throws(() => index.find(fileId))
  const lease = await store.acquire(client, index.find(key), { ...input, key }, "preview")
  const refreshed = page()
  index.page(refreshed, [row as never], "me", "c")
  assert.equal(refreshed.messages[0].bundle![0].bundle![0].media!.key, key)
  assert.equal((await read(lease.token, undefined, "GET", "preview")).status, 200)
  index.page(page(), [{ ...row, revoked_at: "now" } as never], "me", "c")
  assert.throws(() => index.find(key))
  assert.throws(() => index.find(second))
  assert.deepEqual(index.keysForFile(fileId), [])
  assert.equal((await read(lease.token, undefined, "GET", "preview")).status, 404)
  assert.equal(released.length, 1)
})
test("只签发当前页的媒体键，普通文件不可经协议执行，撤回时清除所有引用", async () => {
  const { store, client, input, read, released } = fixture()
  const assets = mediaIndex(() => true)
  const page = { messages: [{ id: "m", kind: "summary" }] } as ReadPage
  const row = {
    conversation_id: "c",
    conversationId: "c",
    sendStatus: "sent",
    id: "m",
    attachmentRef: { type: "remote", fileId: "f" },
    parsedBody: { type: "file", fileId: "f", name: "文档.html", sizeBytes: 10 },
  }
  assets.page(page, [row as never], "me", "c")
  const key = page.messages[0].media!.key
  assert.notEqual(key, "f")
  assert.throws(() => assets.find("f"))
  const lease = await store.acquire(client, assets.find(key), { ...input, key }, "chat")
  assert.equal((await read(lease.token)).status, 404)
  assets.page(page, [{ ...row, revoked_at: "now" } as never], "me", "c")
  assert.throws(() => assets.find(key))
  assert.equal(released.length, 1)
})
