import assert from "node:assert/strict"
import { test } from "node:test"
import { enqueueAttachment } from "../src/features/conversation/attachments/attachment-send.ts"
import { createAttachmentScope } from "../src/features/conversation/attachments/attachment-scope.ts"
import { createImageWindow } from "../src/features/conversation/messages/image-window.ts"
import { sdkStorage } from "../src/features/storage/sdk-storage.ts"
import { observeFiles, type FileSnapshot } from "../src/features/conversation/attachments/file-records.ts"
import type {
  AttachmentInput,
  CloudFile,
  SDKSession,
  HeldFile,
} from "../src/adapters/sdk/contracts.ts"

const ref = { type: "attachment", kind: "image", fileId: "example" } as const

test("图片按实际视口上下各一屏预加载，短距离往返不重取，跨过边界才归还", async () => {
  const acquired: string[] = [], released: string[] = []
  const scope = createAttachmentScope({
    async acquire(fileId) {
      acquired.push(fileId)
      return { fileId, localUri: "file:///fixture/" + fileId, sizeBytes: 1, async release() { released.push(fileId) } }
    },
  }, () => {})
  const pending: Promise<unknown>[] = []
  let updates = 0
  const images = createImageWindow((ids) => {
    updates++
    scope.keep(ids)
    for (const fileId of ids) pending.push(scope.ensure({ ...ref, fileId }))
  })
  // 视口 [600, 900)，预加载区 [300, 1200)，只露出一部分也要加载。
  images.measure("a", { fileId: "newer", y: 150, height: 150 })
  images.measure("b", { fileId: "near", y: 280, height: 170 })
  images.measure("c", { fileId: "current", y: 650, height: 380 })
  images.measure("d", { fileId: "older", y: 1199, height: 120 })
  images.measure("e", { fileId: "far", y: 1200, height: 240 })
  assert.equal(updates, 0)
  images.viewport(300, 600)
  await Promise.all(pending)
  assert.deepEqual(acquired, ["near", "current", "older"])
  images.viewport(300, 601)
  await Promise.all(pending)
  images.viewport(300, 710)
  images.viewport(300, 601)
  assert.equal(updates, 2)
  assert.deepEqual(released, [])
  images.viewport(300, 750)
  await Promise.all(pending)
  assert.deepEqual(acquired, ["near", "current", "older", "far"])
  assert.deepEqual(released, ["near"])
  scope.close()
  assert.equal(released.length, 4)
})

test("键盘改变视口、图片重新排版和同图多次引用时，按实际范围增减资源", () => {
  const windows: string[][] = []
  const images = createImageWindow(ids => windows.push([...ids]))
  images.viewport(400, -15)
  images.measure("a", { fileId: "one", y: 0, height: 190 })
  images.measure("b", { fileId: "one", y: 220, height: 180 })
  images.measure("c", { fileId: "two", y: 790, height: 210 })
  images.remove("a")
  images.viewport(250)
  images.measure("c", { fileId: "two", y: 480, height: 210 })
  images.remove("b")
  images.remove("c")
  assert.deepEqual(windows, [["one"], ["one", "two"], ["one"], ["one", "two"], ["two"], []])
})

test("SDK 缓存清理限定已绑定账号，去重并区分部分失败，不清聊天库", async () => {
  const calls: string[] = []
  const cache = (id: string, n: number) => ({
    async getUsage() {
      return { count: 1, sizeBytes: n }
    },
    async clearCache() {
      calls.push(id)
      if (!n) throw Error("failed")
      return { removed: 1 }
    },
  })
  const account = (id: string, media: number, profile: number, stickerBytes: number) => {
    const attachments = cache(id + "-media", media), avatars = cache(id + "-avatar", profile)
    const stickers = cache(id + "-stickers", stickerBytes)
    const empty = {count:0, sizeBytes:0}
    return sdkStorage({ attachments, avatars, stickers, storage: {
      getUsage: async () => ({
        history: empty,
        attachments: { image: await attachments.getUsage(), video: empty, voice: empty, file: empty, other: empty },
        avatars: await avatars.getUsage(),
        stickers: await stickers.getUsage(),
      }),
      clearAttachments: async () => assert.fail("整体清理不得重复按类别删除"),
    } })
  }
  const a = account("A", 12, 0, 8)
  const b = account("B", 31, 2, 0)
  assert.equal((await a.readUsage()).totalBytes, 20)
  assert.equal((await b.readUsage()).totalBytes, 33)
  assert.deepEqual(await a.clear([...a.actions[0].parts, "image", "media", "stickers"]), { failed: ["secondary"] })
  assert.deepEqual(calls, ["A-media", "A-avatar", "A-stickers"])
  assert.deepEqual(await b.clear(b.actions[0].parts), { failed: ["stickers"] })
  assert.deepEqual(calls.slice(3), ["B-media", "B-avatar", "B-stickers"])
})

test("分项统计不把历史算作缓存；分项清理只提交所选类型并报告跳过的文件", async () => {
  const calls: string[] = []
  const item = { count: 2, sizeBytes: 40 }
  const service = sdkStorage({
    attachments: { clearCache: async () => assert.fail("不能清理其他附件") },
    avatars: { clearCache: async () => assert.fail("不能清理头像") },
    stickers: { clearCache: async () => { calls.push("stickers"); return { removed: 0, skipped: 2 } } },
    storage: {
      getUsage: async () => ({ history: { count: 3, sizeBytes: 200 }, avatars: item, stickers: item,
        attachments: { image: item, video: item, voice: item, file: item, other: item } }),
      clearAttachments: async kind => { calls.push(kind); return { removed: 1, skipped: 1 } },
    },
  })
  const usage = await service.readUsage()
  assert.equal(usage.totalBytes, 480)
  assert.equal(usage.cacheBytes, 280)
  assert.equal(usage.rows.find(row => row.messages)?.clear, undefined)
  const video = usage.rows.find(row => row.label === "视频")!
  assert.deepEqual(await service.clear([video.clear!, video.clear!]), { failed: [], skipped: 1 })
  assert.deepEqual(calls, ["video"])
  assert.deepEqual(await service.clear(["history" as never]), { failed: ["history"] })
  assert.deepEqual(calls, ["video"])
  const stickers = usage.rows.find(row => row.label === "表情缓存")!
  assert.equal(stickers.sizeBytes, 40)
  assert.deepEqual(await service.clear([stickers.clear!, stickers.clear!]), { failed: [], skipped: 2 })
  assert.deepEqual(calls, ["video", "stickers"])
})

test("文件记录只查当前会话，保留同文件的不同消息；撤回及离场后的迟到分页不再展示", async () => {
  const first = Promise.withResolvers<{ items: CloudFile[]; nextCursor: string | null }>()
  const last = Promise.withResolvers<{ items: CloudFile[]; nextCursor: string | null }>()
  const file = (seq: number) => ({
    message_id: String(seq),
    file_id: "shared",
    seq,
    name: "测试.pdf",
    size_bytes: 100,
    created_at: "2026-01-01",
  })
  let notify: Parameters<SDKSession["client"]["subscribe"]>[0] = () => {}
  const seen: FileSnapshot[] = []
  const ready = Promise.withResolvers<void>()
  const cursors: (string | null | undefined)[] = []
  const reader = observeFiles(
    {
      subscribe(fn) {
        notify = fn
        return () => {}
      },
      messages: {
        async get() {
          return null
        },
        async listAttachments() {
          return assert.fail("云端文件不得混用本地游标")
        },
        listCloudAttachments(q) {
          assert.equal(q.conversationId, "room")
          cursors.push(q.cursor)
          return q.cursor ? last.promise : first.promise
        },
      },
    },
    "room",
    (s) => {
      seen.push(s)
      if (!s.loading) ready.resolve()
    },
  )
  await reader.more()
  first.resolve({ items: [file(8), file(5)], nextCursor: "5" })
  await ready.promise
  assert.deepEqual(
    seen.at(-1)?.items.map((f) => f.seq),
    [8, 5],
  )
  notify({ name: "messages.changed", data: { conversationId: "room", removedSeqs: [8] } })
  const next = reader.more()
  reader.close()
  last.resolve({ items: [file(3)], nextCursor: null })
  await next
  assert.deepEqual(cursors, [undefined, "5"])
  assert.deepEqual(
    seen.at(-1)?.items.map((f) => f.seq),
    [5],
  )
})
test("本机媒体分类只显示当前会话的已确认记录，撤回内容和别的会话不可见", async () => {
  for (const type of ["image", "video", "voice"] as const) {
    const sample = {
      id: "mid",
      seq: 1,
      sendStatus: "sent",
      conversationId: "room",
      conversation_id: "room",
      created_at: "2026-12-01T00:00:00Z",
      sender: { type: "user", id: "u" },
      body: {
        type,
        file_id: "fid",
        size_bytes: 200,
        duration_ms: 1200,
        name: "demo.mp4",
        content_type: type === "voice" ? "audio/mp4" : "video/mp4",
      },
    }
    const done = Promise.withResolvers<FileSnapshot>()
    const reader = observeFiles(
      {
        subscribe: () => () => {},
        messages: {
          async get() {
            return null
          },
          async listCloudAttachments() {
            return assert.fail()
          },
          async listAttachments(query) {
            assert.equal(query.type, type)
            assert.equal(query.conversationId, "room")
            return {
              items: [
                sample,
                { ...sample, id: "other", conversationId: "another" },
                { ...sample, id: "revoked", revoked_at: "now" },
                { ...sample, id: "removed", revokedAt: 1000 },
              ],
              nextCursor: null,
            }
          },
        },
      },
      "room",
      (s) => {
        if (!s.loading) done.resolve(s)
      },
      type,
    )
    const result = await done.promise
    reader.close()
    assert.deepEqual(
      result.items.map((item) => item.message?.body.type),
      [type],
    )
    assert.equal(result.more, false)
  }
})

test("同一个文件共用句柄，离开可见区域释放一次，下载失败后可重新获取", async () => {
  let acquired = 0,
    released = 0
  const scope = createAttachmentScope(
    {
      async acquire(fileId) {
        acquired++
        if (acquired === 1) throw Error("private")
        return {
          fileId,
          localUri: "file:///private/example",
          sizeBytes: 7,
          async release() {
            released++
          },
        }
      },
    },
    () => {},
  )
  await assert.rejects(scope.ensure(ref), /附件暂不可用/)
  const [a, b] = await Promise.all([scope.ensure(ref), scope.ensure(ref)])
  assert.equal(a, b)
  assert.equal(acquired, 2)
  scope.keep(new Set())
  scope.close()
  assert.equal(released, 1)
})

test("连续翻过不可用图片只保留可见行的错误，离屏清掉旧状态，再次进入允许重试", async () => {
  const states = new Map<string, string>()
  let requests = 0
  const scope = createAttachmentScope({ async acquire() {
    requests++
    throw Error("unavailable")
  }}, (id, state) => {
    if (state) states.set(id, state.status)
    else states.delete(id)
  })
  for (let i = 0; i < 100; i++) {
    const fileId = String(i)
    scope.keep(new Set([fileId]))
    await assert.rejects(scope.ensure({...ref, fileId}))
    assert.deepEqual([...states], [[fileId, "error"]])
  }
  scope.keep(new Set())
  assert.equal(states.size, 0)
  await assert.rejects(scope.ensure({...ref, fileId:"0"}))
  assert.equal(requests,101)
  scope.close()
})

test("临时归还失败重用原租约，最多重试两次，关闭后的句柄不重试", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise((resolve) => setImmediate(resolve))
  }
  for (const [code, failCount, expected] of [["busy", 1, 2], ["storage", 8, 3], ["closed", 8, 1]] as const) {
    let acquired = 0, attempts = 0, disposed = 0
    const scope = createAttachmentScope({
      async acquire(fileId) {
        acquired++
        return { fileId, localUri: "file:///fixture/one", sizeBytes: 1, async release() {
          if (++attempts <= failCount) throw { code }
        } }
      },
    }, () => {}, async file => ({ uri: file.localUri, async dispose() { disposed++ } }))
    await scope.ensure(ref)
    scope.drop(ref.fileId)
    scope.close()
    await tick(0)
    await tick(100)
    await tick(400)
    await tick(5000)
    assert.deepEqual([attempts, acquired, disposed], [expected, 1, 1])
  }
})

test("账号关闭后晚到的句柄和临时文件不发布，并归还引用", async () => {
  const wait = Promise.withResolvers<HeldFile>(),
    published: string[] = []
  let released = 0
  const scope = createAttachmentScope({ acquire: () => wait.promise }, (_, state) =>
    published.push(state?.status ?? "remove"),
  )
  const pending = scope.ensure(ref)
  await Promise.resolve()
  scope.close()
  wait.resolve({
    fileId: ref.fileId,
    localUri: "file:///private/example",
    sizeBytes: 7,
    async release() {
      released++
    },
  })
  await assert.rejects(pending)
  assert.equal(released, 1)
  assert.deepEqual(published, ["loading"])
})

test("关闭预览时仍在生成的临时副本只释放一次，旧请求不能覆盖再次打开的结果", async () => {
  const prepared = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  let disposed = 0,
    released = 0,
    requests = 0
  const states: string[] = []
  const scope = createAttachmentScope(
    {
      async acquire(fileId) {
        return {
          fileId,
          localUri: "file:///fixture/" + ++requests,
          sizeBytes: 1,
          async release() {
            released++
          },
        }
      },
    },
    (_, s) => states.push(s?.status ?? "remove"),
    async (file) => {
      if (file.localUri.endsWith("/1")) {
        started.resolve()
        await prepared.promise
      }
      return {
        uri: file.localUri,
        async dispose() {
          disposed++
        },
      }
    },
  )
  const previous = scope.ensure(ref)
  await started.promise
  scope.drop(ref.fileId)
  const next = await scope.ensure(ref)
  prepared.resolve()
  await assert.rejects(previous, { code: "cancelled" })
  assert.equal(next.uri, "file:///fixture/2")
  assert.equal(released, 1)
  assert.equal(disposed, 1)
  assert.deepEqual(states, ["loading", "remove", "loading", "ready"])
  scope.close()
  scope.close()
  assert.equal(released, 2)
  assert.equal(disposed, 2)
})

const upload = {
  uri: "file:///cache/example",
  name: "example",
  mimeType: "application/octet-stream",
  sizeBytes: 42,
}
test("图片预览不阻塞队列受理，解码失败只释放一次来源，不重传", async () => {
  const events:string[]=[]
  const gate=Promise.withResolvers<void>()
  const api={
    async sendImage(){events.push("入队");return {localId:27}},
    sendFile:()=>assert.fail(),sendVideo:()=>assert.fail(),sendVoice:()=>assert.fail(),
  }
  await enqueueAttachment(api,"room",{kind:"image",upload,cleanup:()=>events.push("释放")},undefined,
    async id=>{events.push("预览"+id);await gate.promise})
  assert.deepEqual(events,["入队","预览27"])
  gate.reject(Error("解码失败"))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(events,["入队","预览27","释放"])
})

test("四类附件由 SDK 专用方法暂存，不能传递整个文件；本地受理后才释放来源", async () => {
  const calls: string[] = []
  const gate = Promise.withResolvers<void>()
  const send = (kind: string) => async (args: AttachmentInput & { durationMs?: number }) => {
    assert.equal(args.source, upload.uri)
    assert.equal(args.conversationId, "room")
    assert.equal(args.durationMs, kind === "voice" ? 1200 : undefined)
    assert.equal(args.replyToMessageId, kind === "file" ? undefined : "quoted")
    calls.push(kind)
    await gate.promise
    return { localId: 3 }
  }
  const api = {
    sendVoice: send("voice"),
    sendFile: send("file"),
    sendVideo: send("video"),
    sendImage: send("image"),
  }
  const cleanup = () => {
    calls.push("释放")
  }
  const voice = enqueueAttachment(api, "room", { durationMS: 1200, upload, cleanup }, "quoted")
  assert.deepEqual(calls, ["voice"])
  gate.resolve()
  await voice
  for (const kind of ["file", "image", "video"] as const)
    await enqueueAttachment(api, "room", { kind, upload, cleanup }, kind === "file" ? undefined : "quoted")
  assert.deepEqual(calls, ["voice", "释放", "file", "释放", "image", "释放", "video", "释放"])
  await assert.rejects(
    enqueueAttachment(api, "room", {
      kind: "file",
      upload: { ...upload, uri: "https://example.test/file" },
      cleanup,
    }),
  )
  api.sendFile = async () => {
    throw Error("storage")
  }
  await assert.rejects(enqueueAttachment(api, "room", { kind: "file", upload, cleanup }))
  assert.equal(calls.length, 8)
})
