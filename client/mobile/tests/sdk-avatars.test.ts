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
  const pending = source.topicSender("topic", "parent", "s", 5, signal)
  current = null
  assert.equal(await pending, undefined)
})

test("同屏头像共享在途读取，单行离屏不取消其他行，最后一行离开取消且重挂不复用", async () => {
  const calls: AbortSignal[] = []
  const pending = Promise.withResolvers<void>()
  const entity = { type: "user", id: "same" } as const
  const session = {
    account: { key: "account", userId: "a", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: {
      avatars: {
        async get(_type: string, _id: string, { signal }: { signal: AbortSignal }) {
          calls.push(signal)
          await pending.promise
          return {
            id: "same",
            kind: "user",
            localUri: "file:///cache/one.webp",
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
})

test("相同版本聊天头像只在存在挂载行期间复用，原图、失效、换图和过期回退不能复用", async () => {
  let calls = 0,
    stale = false
  const session = {
    account: { key: "user", serverId: "sdk-debug:test", userId: "user", serverUrl: "https://example.test" },
    client: {
      avatars: {
        async get(kind: string, id: string) {
          calls++
          return {
            kind,
            id,
            localUri: "file:///thumb/" + calls,
            contentType: "image/webp",
            sizeBytes: 128,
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
  assert.equal((await thumb(b.signal))?.uri, first?.uri)
  a.abort()
  assert.equal((await thumb(b.signal))?.uri, first?.uri)
  assert.equal(calls, 1)
  assert.notEqual((await loader(target, entity, b.signal))?.uri, first?.uri)
  assert.notEqual((await thumb(b.signal, "v2"))?.uri, first?.uri)
  b.abort()
  const c = new AbortController()
  const remount = await thumb(c.signal)
  assert.notEqual(remount?.uri, first?.uri)
  loader.invalidate()
  assert.notEqual((await thumb(c.signal))?.uri, remount?.uri)
  const refresh = await loader(target, entity, c.signal, true, "v1")
  stale = true
  const fallback = await thumb(c.signal)
  assert.notEqual(fallback?.uri, refresh?.uri)
  assert.notEqual((await thumb(c.signal))?.uri, fallback?.uri)
  current = null
  assert.equal(await thumb(c.signal), null)
  c.abort()
})

test("只按账号内实体读取本地头像，换服、换实例或取消时拒绝发布", async () => {
  const calls: unknown[] = []
  const entity = { type: "app", id: "contact" } as const
  const image = {
    id: entity.id,
    kind: entity.type,
    sizeBytes: 8,
    localUri: "file:///cache/logo.webp",
    contentType: "image/webp",
  }
  const session = {
    account: { key: "account", userId: "a", serverUrl: "https://example.test", serverId: "sdk-debug:s" },
    client: {
      avatars: {
        async get(kind: string, id: string) {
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
