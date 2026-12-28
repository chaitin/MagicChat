import assert from "node:assert/strict"
import { test } from "node:test"
import type { SDKSession } from "../src/adapters/sdk/contracts.ts"
import { sdkAvatarDetails, sdkAvatarLoader } from "../src/adapters/sdk/avatars.ts"
import { sdkAvatarServer } from "../src/adapters/sdk/target.ts"

test("话题角标校验父会话、来源序号与当前实例，不显示错配或已撤回的发送者", async () => {
  const message = {
    id: "s",
    conversation_id: "parent",
    seq: 5,
    sender: { type: "user", id: "a" },
    revoked: false,
  }
  const session = {
    client: {
      messages: { get: async () => message },
      contacts: { getUsers: async () => [{ id: "a", name: "甲", avatar: "v1" }] },
    },
  } as unknown as SDKSession
  let current: SDKSession | null = session
  const source = sdkAvatarDetails({ current: () => current }, session)
  const signal = new AbortController().signal
  assert.equal((await source.topicSender("topic", "parent", "s", 5, signal))?.name, "甲")
  assert.equal(await source.topicSender("topic", "other", "s", 5, signal), undefined)
  assert.equal(await source.topicSender("topic", "parent", "s", 6, signal), undefined)
  message.revoked = true
  assert.equal(await source.topicSender("topic", "parent", "s", 5, signal), undefined)
  message.revoked = false
  Object.assign(message, { conversationId: "other", senderType: "user", senderId: "a" })
  assert.equal(await source.topicSender("topic", "parent", "s", 5, signal), undefined)
  Object.assign(message, { conversationId: "parent", sender: undefined })
  assert.equal((await source.topicSender("topic", "parent", "s", 5, signal))?.name, "甲")
  Object.assign(message, { revokedAt: 1000 })
  assert.equal(await source.topicSender("topic", "parent", "s", 5, signal), undefined)
  Object.assign(message, { revokedAt: null })
  const pending = source.topicSender("topic", "parent", "s", 5, signal)
  current = null
  assert.equal(await pending, undefined)
})

test("同屏头像共享在途读取，单行离屏不取消其他行，最后一行离开取消且重挂不复用", async () => {
  const calls: AbortSignal[] = []
  let releases = 0
  const pending = Promise.withResolvers<void>()
  const entity = { type: "user", id: "same" } as const
  const session = {
    account: { key: "account", userId: "a", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: {
      avatars: {
        async acquire(_type: string, _id: string, { signal }: { signal: AbortSignal }) {
          calls.push(signal)
          await pending.promise
          return {
            id: "same",
            kind: "user",
            localUri: "file:///cache/one.webp",
            async release() { releases++ },
            sizeBytes: 24,
            contentType: "image/webp",
          }
        },
      },
    },
  } as unknown as SDKSession
  const server = sdkAvatarServer(session.account)
  const load = sdkAvatarLoader({ current: () => session }, session)
  const a = new AbortController(),
    b = new AbortController(),
    c = new AbortController()
  const one = load(server, entity, a.signal),
    two = load(server, entity, b.signal)
  assert.equal(calls.length, 1)
  a.abort()
  assert.equal(calls[0].aborted, false)
  b.abort()
  assert.equal(calls[0].aborted, true)
  const three = load(server, entity, c.signal)
  assert.equal(calls.length, 2)
  pending.resolve()
  assert.equal(await one, null)
  assert.equal(await two, null)
  assert.equal((await three)?.uri, "file:///cache/one.webp")
  assert.equal(releases, 1, "已无人等待的迟到结果应归还")
  c.abort()
  await Promise.resolve()
  assert.equal(releases, 2, "原图预览关闭后归还句柄")
})

test("聊天头像可在首帧复用上次的本地文件；原图、失效、换图和过期回退隔离", async () => {
  let calls = 0,
    stale = false
  let released = 0
  const session = {
    account: { key: "user", serverId: "sdk-debug:test", userId: "user", serverUrl: "https://example.test" },
    client: {
      avatars: {
        async acquire(kind: string, id: string) {
          calls++
          return {
            kind,
            id,
            localUri: "file:///thumb/" + calls,
            contentType: "image/webp",
            sizeBytes: 128,
            async release() { released++ },
            stale,
          }
        },
      },
    },
  } as unknown as SDKSession
  let current: SDKSession | null = session
  const loader = sdkAvatarLoader({ current: () => current }, session)
  const target = sdkAvatarServer(session.account)
  const entity = { id: "contact", type: "user" } as const
  const a = new AbortController(),
    b = new AbortController()
  const thumb = (signal: AbortSignal, version = "v1") => loader(target, entity, signal, false, version)
  const first = await thumb(a.signal)
  assert.equal(loader.peek(target, entity)?.uri, first?.uri)
  assert.equal(loader.peek({ ...target, url: "https://other.invalid" }, entity), null)
  assert.equal(loader.peek({ ...target, id: "other" }, entity), null)
  assert.equal(loader.peek(target, { ...entity, type: "app" }), null)
  assert.equal((await thumb(b.signal))?.uri, first?.uri)
  a.abort()
  await Promise.resolve()
  assert.equal(released, 0)
  assert.equal((await thumb(b.signal))?.uri, first?.uri)
  assert.equal(calls, 1)
  assert.notEqual((await loader(target, entity, b.signal))?.uri, first?.uri)
  const newer = await thumb(b.signal, "v2")
  assert.notEqual(newer?.uri, first?.uri)
  b.abort()
  await Promise.resolve()
  assert.equal(released, 2, "只为最近的头像保留文件句柄")
  assert.equal(loader.peek(target, entity)?.uri, newer?.uri)
  const c = new AbortController()
  const remount = await thumb(c.signal, "v2")
  assert.equal(remount?.uri, newer?.uri)
  assert.equal(calls, 3)
  loader.invalidate()
  assert.equal(loader.peek(target, entity), null)
  assert.notEqual((await thumb(c.signal))?.uri, remount?.uri)
  const refresh = await loader(target, entity, c.signal, true, "v1")
  stale = true
  const fallback = await thumb(c.signal)
  assert.notEqual(fallback?.uri, refresh?.uri)
  assert.notEqual((await thumb(c.signal))?.uri, fallback?.uri)
  current = null
  assert.equal(loader.peek(target, entity), null)
  assert.equal(await thumb(c.signal), null)
  c.abort()
})

test("聊天小头像只读本地缓存时不下载，容量受限且清理、失效和迟到结果不再复用", async () => {
  const options: boolean[] = [], released: string[] = []
  const gate = Promise.withResolvers<void>()
  const session = {
    account: { key: "account", userId: "a", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: { avatars: { async acquire(kind: string, id: string, opts: { cacheOnly?: boolean }) {
      options.push(!!opts.cacheOnly)
      if (id === "late") await gate.promise
      return { id, kind, localUri: "file:///cache/" + id, contentType: "image/png", sizeBytes: 50,
        async release() { released.push(id) } }
    } } },
  } as unknown as SDKSession
  let current: SDKSession | null = session
  const loader = sdkAvatarLoader({ current: () => current }, session)
  const server = sdkAvatarServer(session.account)
  const target = (id: string) => ({ id, type: "user" } as const)
  for (let i = 0; i < 33; i++) {
    const a = new AbortController()
    await loader(server, target(String(i)), a.signal, false, i === 0 ? "" : "v1")
    a.abort()
  }
  await Promise.resolve()
  assert.equal(options[0], true)
  assert.equal(options[1], false)
  assert.equal(loader.peek(server, target("0")), null)
  assert.equal(loader.peek(server, target("32"))?.uri, "file:///cache/32")
  assert.deepEqual(released, ["0"])
  current = { ...session, client: { ...session.client } }
  assert.equal(loader.peek(server, target("32")), null)
  current = session
  const request = new AbortController()
  const late = loader(server, target("late"), request.signal, false, "v1")
  loader.invalidate()
  gate.resolve()
  assert.equal(await late, null)
  request.abort()
  await Promise.resolve()
  assert.equal(loader.peek(server, target("late")), null)
  assert.equal(released.length, 34)
  assert.equal(new Set(released).size, 34)
})

test("相同成员合并首屏请求；换图拒绝慢结果，移除和失效后只在最后一行离开时释放", async () => {
  const gate = Promise.withResolvers<void>()
  const released: number[] = []
  let calls = 0
  const session = {
    account: { key: "a", userId: "u", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: { avatars: {
      async acquire(kind: string, id: string) {
        const n = ++calls
        if (n === 2) await gate.promise
        if (n === 4) return null
        return { id, kind, localUri: "file:///thumb/" + n, contentType: "image/webp", sizeBytes: 100,
          async release() { released.push(n) } }
      },
    } },
  } as unknown as SDKSession
  const load = sdkAvatarLoader({ current: () => session }, session)
  const server = sdkAvatarServer(session.account)
  const entity = { type: "user", id: "member" } as const
  const a = new AbortController(), b = new AbortController(), c = new AbortController()
  const first = load(server, entity, a.signal, false, "v1")
  const second = load(server, entity, b.signal, false, "v1")
  a.abort()
  assert.equal(await first, null)
  assert.equal((await second)?.uri, "file:///thumb/1")
  assert.equal(calls, 1)
  const slow = load(server, entity, c.signal, false, "v2")
  assert.equal(load.peek(server, entity)?.uri, "file:///thumb/1")
  const current = await load(server, entity, c.signal, false, "v3")
  gate.resolve()
  assert.equal(await slow, null)
  assert.equal(load.peek(server, entity)?.uri, current?.uri)
  assert.equal(await load(server, entity, c.signal, false, ""), null)
  assert.equal(load.peek(server, entity), null)
  load.invalidate()
  await Promise.resolve()
  assert.deepEqual(released, [2])
  b.abort()
  c.abort()
  await Promise.resolve()
  assert.deepEqual(released, [2, 1, 3])
})

test("资料同步不会打断正在读取的头像；撤权或换图只取消对应实体", async () => {
  const gate = Promise.withResolvers<void>()
  const signals = new Map<string, AbortSignal>()
  const session = {
    account: { key: "u", userId: "u", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: { avatars: {
      async acquire(kind: string, id: string, { signal }: { signal: AbortSignal }) {
        signals.set(id, signal)
        await gate.promise
        return { id, kind, localUri: "file:///cache/" + id, contentType: "image/png", sizeBytes: 50, async release() {} }
      },
    } },
  } as unknown as SDKSession
  const load = sdkAvatarLoader({ current: () => session }, session)
  const target = sdkAvatarServer(session.account)
  const user = { type: "user", id: "member" } as const
  const other = { type: "user", id: "other" } as const
  const cancel = new AbortController()
  const request = load(target, user, cancel.signal, false, "v1")
  const revoked = load(target, other, cancel.signal, false, "v1")
  load.profileChanged(user)
  load.profileChanged(other, true)
  assert.equal(signals.get(user.id)?.aborted, false)
  assert.equal(signals.get(other.id)?.aborted, true)
  gate.resolve()
  assert.equal((await request)?.uri, "file:///cache/member")
  assert.equal(await revoked, null)
  cancel.abort()
  load.profileChanged({ ...user, type: "app" }, true)
  assert.ok(load.peek(target, user))
  load.profileChanged(user, true)
  assert.equal(load.peek(target, user), null)
})

test("只按账号内实体读取本地头像，换服、换实例或取消时拒绝发布", async () => {
  const calls: unknown[] = []
  const entity = { type: "app", id: "contact" } as const
  const image = {
    id: entity.id,
    kind: entity.type,
    sizeBytes: 8,
    localUri: "file:///cache/logo.webp",
    async release() {},
    contentType: "image/webp",
  }
  const session = {
    account: { key: "account", userId: "a", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: {
      avatars: {
        async acquire(kind: string, id: string) {
          calls.push({ kind, id })
          return image
        },
      },
    },
  } as unknown as SDKSession
  let current = session
  const load = sdkAvatarLoader({ current: () => current }, session)
  const server = sdkAvatarServer(session.account)
  const cancel = new AbortController()
  for (const target of [
    { ...server, url: "https://other.test" },
    { ...server, id: "other" },
  ])
    assert.equal(await load(target, entity, cancel.signal), null)
  assert.equal((await load(server, entity, cancel.signal))?.uri, image.localUri)
  assert.deepEqual(calls, [{ kind: "app", id: entity.id }])
  image.localUri = "file:///cache/no-extension"
  for (const type of ["image/svg+xml", "image/gif"]) {
    image.contentType = type
    assert.equal((await load(server, entity, cancel.signal))?.mimeType, type)
  }
  image.contentType = "text/html"
  assert.equal(await load(server, entity, cancel.signal), null)
  image.contentType = "image/webp"
  assert.equal(await load(server, { type: "user", id: entity.id }, cancel.signal), null)
  image.localUri = "https://example.test/unsafe"
  assert.equal(await load(server, entity, cancel.signal), null)
  image.localUri = "file:///cache/logo.webp"
  const stale = load(server, entity, cancel.signal)
  current = { ...session, client: { ...session.client } }
  assert.equal(await stale, null)
  current = session
  const pending = load(server, entity, cancel.signal)
  cancel.abort()
  assert.equal(await pending, null)
})
