import assert from "node:assert/strict"
import test from "node:test"
import {
  addStickerFavorite,
  requestSticker,
  stickerError,
  watchStickerCatalog,
  type Catalog,
  type StickerAPI,
  type StickerFavoriteAPI,
} from "../src/features/conversation/stickers/sticker-resources.ts"
import type { HeldSticker, StickerList } from "../src/adapters/sdk/contracts.ts"

const first = { id: "builtin:0002", name: "🥳", url: "/original.webp", thumbnailUrl: "/cover.webp" }
const list: StickerList = { initialized: true, builtinItems: [first], items: [] }
const flush = () => new Promise((resolve) => setImmediate(resolve))

test("在线页共用本地快照，刷新失败保留旧列表，关闭后忽略迟到响应", async () => {
  const refresh = Promise.withResolvers<StickerList>()
  const snapshots: Catalog[] = []
  let reads = 0, stopped = 0
  let signal: AbortSignal | undefined
  const api = {
    watch(fn) { fn(list); return () => stopped++ },
    refresh(options) { reads++; signal = options?.signal; return refresh.promise },
  } as StickerAPI
  const view = watchStickerCatalog(api, (state) => snapshots.push(state))
  await view.refresh()
  assert.equal(reads, 1)
  assert.equal(snapshots.at(-1)?.list, list)
  refresh.reject({ code: "offline", outcome: "unknown", execution: "unknown", recovery: "retry" })
  await flush()
  assert.equal(snapshots.at(-1)?.list, list)
  assert.match(snapshots.at(-1)?.error ?? "", /离线/)
  assert.match(stickerError({ code: "forbidden", outcome: "unknown", execution: "rejected" }), /权限/)
  assert.match(stickerError({ code: "offline", execution: "unknown", recovery: "reconcile" }), /核对/)
  const retry = view.refresh()
  assert.equal(reads, 2)
  const count = snapshots.length
  view.close()
  await retry
  assert.equal(signal?.aborted, true)
  assert.equal(stopped, 1)
  assert.equal(snapshots.length, count)
})

test("目录以 SDK 订阅为准，较晚返回的刷新结果不会覆盖刚发生的收藏变化", async () => {
  const refresh = Promise.withResolvers<StickerList>()
  let notify!: (list: StickerList) => void
  let latest: Catalog | undefined
  const api = {
    watch(fn) { notify = fn; fn(list); return () => {} },
    refresh: () => refresh.promise,
  } as StickerAPI
  const view = watchStickerCatalog(api, (value) => { latest = value })
  const added = { ...list, items: [first] }
  notify(added)
  refresh.resolve(list)
  await flush()
  assert.equal(latest?.busy, false)
  assert.equal(latest?.list, added)
  view.close()
  notify(list)
  assert.equal(latest?.list, added)
})

test("仅收藏已有表情，待同步时只刷新目录，额度用完不引导用户在手机移除", async () => {
  const calls: string[] = []
  const api = {
    async add(id) { calls.push("add:" + id); return { sticker: first, syncPending: true } },
    async refresh() { calls.push("refresh"); throw Error("offline") },
  } satisfies StickerFavoriteAPI
  assert.match(await addStickerFavorite(api, first.id), /核对/)
  assert.deepEqual(calls, ["add:" + first.id, "refresh"])
  assert.match(stickerError({ code: "sticker_limit_reached" }), /网页端/)
})

test("离屏后的迟到句柄立即归还，解码错误只作废一次，不为封面另行请求原图", async () => {
  const request = Promise.withResolvers<HeldSticker>()
  const variants: string[] = [], released: boolean[] = []
  const images: (HeldSticker | null)[] = []
  const api = {
    acquireImage(id, options) {
      assert.equal(id, first.id)
      variants.push(options!.variant!)
      return request.promise
    },
  } satisfies Pick<StickerAPI, "acquireImage">
  const item: HeldSticker = {
    id: first.id, localUri: "file:///cache/one", sizeBytes: 24, contentType: "image/webp",
    originalFallback: true, async release(o) { released.push(!!o?.invalid) },
  }
  const late = requestSticker(api, first.id, "thumbnail", (value) => images.push(value))
  late.close()
  request.resolve(item)
  await flush()
  assert.deepEqual(images, [])
  assert.deepEqual(released, [false])
  const active = requestSticker(api, first.id, "thumbnail", (value) => images.push(value))
  await flush()
  assert.equal(images[0], item)
  active.invalid()
  active.close()
  assert.equal(images[1], null)
  assert.deepEqual(released, [false, true])
  assert.deepEqual(variants, ["thumbnail", "thumbnail"])
})

test("非本地或不匹配的资源不能渲染，也不能作为解码失败作废", async () => {
  const released: unknown[] = [], images: unknown[] = []
  for (const [id, localUri] of [["wrong", "file:///cache/wrong"], [first.id, "https://example.invalid/a"]]) {
    const view = requestSticker({
      async acquireImage() {
        return { id, localUri, contentType: "image/webp", sizeBytes: 1, async release(o) { released.push(o) } }
      },
    }, first.id, "original", (value) => images.push(value))
    await flush()
    view.close()
  }
  assert.deepEqual(images, [null, null])
  assert.deepEqual(released, [undefined, undefined])
})
