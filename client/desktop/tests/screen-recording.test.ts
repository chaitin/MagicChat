import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, readdir, rm, stat, truncate, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import ts from "typescript"
import { AuthFailure } from "../src/shared/auth.ts"
import { createScreenshotProvider, type ScreenshotSDK } from "../src/main/screenshot-provider.ts"
import * as policy from "../src/main/message-files/selection-policy.ts"
import type { SelectedMessageFileStore } from "../src/main/message-files/selected-message-file-store.ts"

// 单测不打开系统文件选择器、读取桌面或访问剪贴板，仅写入隔离目录的合成数据。
const require = createRequire(import.meta.url)
const source = readFileSync(
  new URL("../src/main/message-files/selected-message-file-store.ts", import.meta.url),
  "utf8",
)
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const storeModule: { SelectedMessageFileStore?: typeof SelectedMessageFileStore } = {}
new Function("exports", "require", compiled)(storeModule, (name: string) => {
  if (name === "electron" || name === "../local-file-response") return {}
  if (name === "../../shared/auth") return { AuthFailure }
  if (name === "./selection-policy") return policy
  return require(name)
})

type Kit = ReturnType<ScreenshotSDK["createSnapKit"]>
type Start = NonNullable<Kit["startRecording"]>
type Session = NonNullable<Awaited<ReturnType<Start>>>

const metadata = { width: 322, height: 182, durationMs: 5600, reason: "stopped" as const }
async function fixture(
  t: TestContext,
  startRecording?: Start,
  enabled = true,
  previewRecording: Kit["previewRecording"] = async () => "action",
) {
  const root = await mkdtemp(path.join(tmpdir(), "magicchat-record-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = new storeModule.SelectedMessageFileStore!(root)
  const events: string[] = []
  const kit: Kit = {
    init: async () => {},
    capture: async () => null,
    capabilities: () => ({ recording: enabled }),
    startRecording,
    previewRecording,
  }
  const provider = createScreenshotProvider(() => ({ version: "test", createSnapKit: () => kit }), {
    onStateChange: (state) => events.push(state.stopToken ? "live" : (state.busy ?? "idle")),
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  return {
    files,
    provider,
    events,
    root,
    entries: () => readdir(path.join(root, "pending-uploads")),
  }
}

function controlled(record: (options: Parameters<Start>[0]) => Session["finished"]): Start {
  return async (options) => {
    const finished = record(options)
    return { finished, stop: () => finished, cancel: () => finished }
  }
}

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test("首帧后才允许停止，连点和过期按钮不影响下一次录制，原请求只交付一次", async (t) => {
  let stops = 0
  let live = gate()
  let finish = gate()
  let entered = gate()
  const { provider, files } = await fixture(t, async ({ path }) => {
    entered.resolve()
    await live.promise
    const finished = finish.promise.then(async () => {
      await writeFile(path, "clip", { flag: "wx" })
      return { ...metadata, path, sizeBytes: 4 }
    })
    return {
      finished,
      cancel: () => finished,
      stop() {
        stops++
        return finished
      },
    }
  })
  let last = ""
  for (let i = 0; i < 2; i++) {
    const pending = provider.record(files, "a", "room")
    await entered.promise
    assert.equal(provider.state().stopToken, undefined)
    provider.stopRecording(last)
    live.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const token = provider.state().stopToken
    assert.ok(token && token !== last)
    provider.stopRecording(last)
    assert.equal(stops, i)
    provider.stopRecording(token)
    provider.stopRecording(token)
    assert.equal(stops, i + 1)
    assert.equal(provider.state().stopToken, undefined)
    await assert.rejects(provider.capture(), { code: "screenshot_busy" })
    finish.resolve()
    const video = await pending
    assert.ok(video)
    assert.equal(provider.state().busy, null)
    await files.release(video.token, "a")
    last = token
    live = gate()
    finish = gate()
    entered = gate()
  }
})

test("选区取消和首帧后的快速失败都能恢复空闲，不残留可停止的会话", async (t) => {
  for (const mode of ["cancel", "error"]) {
    const { provider, files, entries } = await fixture(t, async () => {
      if (mode === "cancel") return null
      const finished = Promise.reject(
        Object.assign(new Error("原生错误"), { code: "OUTPUT_FAILED" }),
      )
      return { finished, stop: () => finished, cancel: () => finished }
    })
    const result = provider.record(files, "a", "room")
    if (mode === "cancel") assert.equal(await result, null)
    else await assert.rejects(result, { code: "recording_output_failed" })
    assert.equal(provider.state().busy, null)
    assert.equal(provider.state().stopToken, undefined)
    assert.deepEqual(await entries(), [])
  }
})

test("SDK 缺少录屏接口或平台不支持时不显示入口，截图仍可用", async (t) => {
  for (const [record, enabled] of [
    [undefined, true],
    [async () => null, false],
  ] as const) {
    const { files, provider } = await fixture(t, record, enabled)
    assert.equal(provider.state().recordingAvailable, false)
    await assert.rejects(provider.record(files, "t", "c"), { code: "recording_unavailable" })
    await provider.capture()
  }
})

test("录屏只签发当前账号和原会话的 MP4 预览令牌，关闭时删除，发送后移交上传队列", async (t) => {
  const { files, provider, events, root, entries } = await fixture(
    t,
    controlled(async (options) => {
      assert.equal(options.countdownSec, 0)
      assert.equal(Object.hasOwn(options, "maxDurationMs"), false)
      assert.equal(path.extname(options.path), ".mp4")
      assert.equal(path.dirname(options.path), path.join(root, "pending-uploads"))
      await writeFile(options.path, "test", { flag: "wx" })
      return { ...metadata, path: options.path, sizeBytes: 4 }
    }),
  )
  assert.equal(provider.state().recordingAvailable, true)
  const video = await provider.record(files, "a", "room")
  assert.ok(video)
  assert.equal(video.contentType, "video/mp4")
  assert.equal(video.resourceUrl, "jiying-media://selection/a/" + video.token)
  assert.equal("path" in video, false)
  assert.deepEqual(events, ["idle", "recording", "live", "recording", "idle"])
  const get = (target: string, room: string) =>
    files.getMedia(video.token, target, "video", "invalid_video_selection", room)
  assert.throws(() => get("b", "room"))
  assert.throws(() => get("a", "other"))
  assert.throws(() => files.getFile(video.token, "a"))
  assert.equal(get("a", "room").staged, true)
  await files.release(video.token, "a")
  assert.deepEqual(await entries(), [])
  const next = await provider.record(files, "a", "room")
  assert.ok(next)
  const selected = files.getMedia(next.token, "a", "video", "invalid_video_selection", "room")
  files.consume(next.token, "a")
  await files.discardRecordings()
  assert.equal((await stat(selected.path)).size, 4)
})

test("锁屏、换会话或退出时撤销录制，保存阶段迟到的文件不会被交付", async (t) => {
  for (const action of ["cancel", "cancelRecording", "close"] as const) {
    let started!: (signal: AbortSignal) => void
    const start = new Promise<AbortSignal>((resolve) => {
      started = resolve
    })
    let release!: () => void
    const done = new Promise<void>((resolve) => {
      release = resolve
    })
    const { provider, files, entries } = await fixture(
      t,
      controlled(async ({ path, signal }) => {
        assert.ok(signal)
        started(signal)
        await done
        await writeFile(path, "late")
        return { ...metadata, path, sizeBytes: 4 }
      }),
    )
    const recording = provider.record(files, "a", "room")
    const signal = await start
    await assert.rejects(provider.capture(), { code: "screenshot_busy" })
    await assert.rejects(provider.record(files, "a", "room"), { code: "screenshot_busy" })
    const stopping = provider[action]()
    assert.ok(signal.aborted)
    assert.equal(provider.state().stopToken, undefined)
    assert.equal(provider.state().busy, "recording")
    if (action === "close") assert.ok(stopping)
    release()
    await stopping
    assert.equal(await recording, null)
    assert.deepEqual(await entries(), [])
    assert.equal(provider.state().busy, null)
  }
})

const originalClip = controlled(async ({ path }) => {
  await writeFile(path, "clip", { flag: "wx" })
  return { ...metadata, path, sizeBytes: 4 }
})

test("保存、关闭或预览失败不签发聊天令牌，原片不残留", async (t) => {
  for (const choice of ["saved", null, "failed"] as const) {
    let calls = 0
    const { provider, files, entries } = await fixture(
      t,
      originalClip,
      true,
      async (video, options) => {
        calls++
        assert.ok(options)
        assert.equal(options.actionLabel, "去发送")
        assert.equal(options.locale, "zh-CN")
        assert.equal(video.durationMs, 5600)
        assert.equal((await stat(video.path)).size, 4)
        if (choice === "failed") throw new Error(video.path)
        return choice
      },
    )
    const result = provider.record(files, "a", "room")
    if (choice === "failed") await assert.rejects(result, { code: "recording_preview_failed" })
    else assert.equal(await result, null)
    assert.equal(calls, 1)
    assert.deepEqual(await entries(), [])
    assert.equal(provider.state().busy, null)
  }
})

test("预览期间撤销会话，迟到的去发送操作不能交付原片", async (t) => {
  const opened = gate(),
    finish = gate()
  let aborted = false
  const { provider, files, entries } = await fixture(
    t,
    originalClip,
    true,
    async (_video, options) => {
      const signal = options?.signal
      assert.ok(signal)
      opened.resolve()
      await finish.promise
      aborted = signal.aborted
      return "action"
    },
  )
  const pending = provider.record(files, "a", "room")
  await opened.promise
  assert.equal(provider.state().stopToken, undefined)
  await assert.rejects(provider.capture(), { code: "screenshot_busy" })
  provider.cancelRecording()
  finish.resolve()
  assert.equal(await pending, null)
  assert.ok(aborted)
  assert.deepEqual(await entries(), [])
})

test("超过聊天上限时仅允许本地导出，预览期间文件变化则禁止发送", async (t) => {
  for (const large of [true, false]) {
    const { provider, files, entries } = await fixture(
      t,
      controlled(async ({ path }) => {
        const sizeBytes = large ? 100 * 1024 * 1024 + 1 : 4
        await writeFile(path, "clip")
        if (large) await truncate(path, sizeBytes)
        return { ...metadata, path, sizeBytes }
      }),
      true,
      async (video, options) => {
        if (large) {
          assert.equal(options?.actionLabel, undefined)
          return "saved"
        }
        await writeFile(video.path, "changed")
        return "action"
      },
    )
    const pending = provider.record(files, "a", "room")
    if (large) assert.equal(await pending, null)
    else await assert.rejects(pending, { code: "invalid_video" })
    assert.deepEqual(await entries(), [])
  }
})

test("录屏取消、异常、文件过大或返回了其他路径均不留暂存文件", async (t) => {
  for (const mode of ["cancel", "error", "large", "wrongPath"] as const) {
    const { provider, files, entries } = await fixture(
      t,
      controlled(async ({ path }) => {
        await writeFile(path, "bad")
        if (mode === "cancel") return null
        if (mode === "error") throw new Error(path)
        if (mode === "wrongPath") return { ...metadata, path: path + ".other", sizeBytes: 3 }
        const sizeBytes = 100 * 1024 * 1024 + 1
        await truncate(path, sizeBytes)
        return { ...metadata, path, sizeBytes }
      }),
    )
    const recording = provider.record(files, "a", "room")
    if (mode === "cancel") assert.equal(await recording, null)
    else
      await assert.rejects(
        recording,
        (e: unknown) =>
          e instanceof AuthFailure &&
          !e.message.includes(".mp4") &&
          e.code ===
            { large: "video_too_large", wrongPath: "invalid_video", error: "recording_failed" }[
              mode
            ],
      )
    assert.deepEqual(await entries(), [])
    await provider.capture()
  }
})
