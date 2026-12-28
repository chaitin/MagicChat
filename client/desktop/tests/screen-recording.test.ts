import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, readFile, readdir, rename, rm, stat, truncate, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import ts from "typescript"
import { AuthFailure } from "../src/shared/auth.ts"
import { createScreenshotProvider, type ScreenshotSDK } from "../src/main/screenshot-provider.ts"
import * as policy from "../src/main/message-files/selection-policy.ts"
import * as identity from "../src/main/message-files/file-identity.ts"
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
const dialog = { showSaveDialog: async () => ({ canceled: true, filePath: "" }) }
new Function("exports", "require", compiled)(storeModule, (name: string) => {
  if (name === "electron") return { dialog }
  if (name === "../local-file-response") return {}
  if (name === "../../shared/auth") return { AuthFailure }
  if (name === "./selection-policy") return policy
  if (name === "./file-identity") return identity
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

test("无会话的全局快捷键录屏只能保存，预览不能签发发送令牌", async (t) => {
  let previewed = false
  const { files, provider, entries } = await fixture(
    t,
    controlled(async ({ path }) => {
      await writeFile(path, "test", { flag: "wx" })
      return { ...metadata, path, sizeBytes: 4 }
    }),
    true,
    async (_, options) => {
      previewed = true
      assert.equal(options?.actionLabel, undefined)
      return "action"
    },
  )
  assert.equal(await provider.record(files), null)
  assert.equal(previewed, true)
  assert.deepEqual(await entries(), [])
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

test("保存或关闭预览不签发聊天令牌，原片不残留", async (t) => {
  for (const choice of ["saved", null] as const) {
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
        return choice
      },
    )
    assert.equal(await provider.record(files, "a", "room"), null)
    assert.equal(calls, 1)
    assert.deepEqual(await entries(), [])
    assert.equal(provider.state().busy, null)
  }
})

test("独立预览失败时可另存原片，不覆盖已有文件、不进入聊天发送", async (t) => {
  const { provider, files, root, entries } = await fixture(t, originalClip, true, async () => {
    throw new Error("无法解码")
  })
  const existing = path.join(root, "已有.mp4")
  const target = path.join(root, "另存.mp4")
  await writeFile(existing, "keep")
  const choices = [existing, target]
  t.mock.method(dialog, "showSaveDialog", async () => {
    const filePath = choices.shift()
    return { canceled: !filePath, filePath }
  })
  assert.equal(await provider.record(files, "a", "room"), null)
  assert.equal(await readFile(existing, "utf8"), "keep")
  assert.equal(await readFile(target, "utf8"), "clip")
  assert.equal(
    (await readdir(root)).some((name) => name.endsWith(".part")),
    false,
  )
  assert.deepEqual(await entries(), [])
})

test("备用另存对话框尚未返回时撤销，不阻塞退出也不接受迟到的路径", async (t) => {
  const { provider, files, root, entries } = await fixture(t, originalClip, true, async () => {
    throw new Error("无法解码")
  })
  const opened = gate()
  const choose = gate()
  const filePath = path.join(root, "迟到.mp4")
  t.mock.method(dialog, "showSaveDialog", async () => {
    opened.resolve()
    await choose.promise
    return { canceled: false, filePath }
  })
  const pending = provider.record(files, "a", "room")
  await opened.promise
  await provider.close()
  assert.equal(await pending, null)
  assert.deepEqual(await entries(), [])
  choose.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await assert.rejects(stat(filePath), { code: "ENOENT" })
})

test("预览时或待发送时被换成同大小文件，不发送、不删除替代文件", async (t) => {
  for (const phase of ["preview", "confirm"]) {
    let output = ""
    const replace = async () => {
      await rename(output, output + ".original")
      await writeFile(output, "swap")
    }
    const { files, provider } = await fixture(t, originalClip, true, async (video) => {
      output = video.path
      if (phase === "preview") await replace()
      return "action"
    })
    const result = provider.record(files, "a", "room")
    if (phase === "preview") {
      await assert.rejects(result, { code: "invalid_video" })
    } else {
      const video = await result
      assert.ok(video)
      const file = files.getMedia(video.token, "a", "video", "invalid_video_selection", "room")
      await replace()
      assert.equal((await files.createSelectionResponse("a", video.token)).status, 404)
      await assert.rejects(files.assertUnchanged(file, "video_changed", "视频已变化"), {
        code: "video_changed",
      })
      await files.release(video.token, "a")
    }
    assert.equal(await readFile(output, "utf8"), "swap")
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

test("令牌超时与入队重叠时保留已确认的上传源，重复清理也等待移除未发送文件", async (t) => {
  const { files, provider } = await fixture(t, originalClip)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const video = await provider.record(files, "a", "room")
  assert.ok(video)
  const selected = files.getMedia(video.token, "a", "video", "invalid_video_selection", "room")
  const sent = await files.enqueueVideo(selected, async () => {
    t.mock.timers.tick(policy.selectionLifetimeMs)
    assert.throws(() =>
      files.getMedia(video.token, "a", "video", "invalid_video_selection", "room"),
    )
    return "ok"
  })
  assert.equal(sent, "ok")
  assert.equal(await readFile(selected.path, "utf8"), "clip")
  const next = await provider.record(files, "a", "room")
  assert.ok(next)
  const unsent = files.getMedia(next.token, "a", "video", "invalid_video_selection", "room")
  void files.discardRecordings()
  const closing = files.discardRecordings()
  assert.ok(closing)
  await closing
  await assert.rejects(stat(unsent.path), { code: "ENOENT" })
})

test("录屏令牌在入队期间失效，不重复发送，成功后由上传队列接管、失败后清理", async (t) => {
  for (const success of [true, false]) {
    const { files, provider, entries } = await fixture(t, originalClip)
    const video = await provider.record(files, "a", "room")
    assert.ok(video)
    const file = files.getMedia(video.token, "a", "video", "invalid_video_selection", "room")
    const entered = gate(),
      finish = gate()
    const sending = files.enqueueVideo(file, async (localIdentity) => {
      assert.equal(localIdentity, identity.fileIdentity(await stat(file.path)))
      entered.resolve()
      await finish.promise
      if (!success) throw new Error("入队失败")
      return "ok"
    })
    await entered.promise
    await assert.rejects(
      files.enqueueVideo(file, async () => assert.fail()),
      { code: "invalid_video_selection" },
    )
    await files.discardRecordings()
    assert.equal(await readFile(file.path, "utf8"), "clip")
    finish.resolve()
    if (success) {
      assert.equal(await sending, "ok")
      assert.equal(await readFile(file.path, "utf8"), "clip")
    } else {
      await assert.rejects(sending, /入队失败/)
      assert.deepEqual(await entries(), [])
    }
  }
})

test("取消或报错时不删除 SDK 未交付的同名文件", async (t) => {
  for (const cancel of [true, false]) {
    let otherPath = ""
    const { provider, files } = await fixture(
      t,
      controlled(async ({ path }) => {
        otherPath = path
        await writeFile(path, "已有文件")
        if (cancel) return null
        throw new Error("拒绝覆盖")
      }),
    )
    const pending = provider.record(files, "a", "room")
    if (cancel) assert.equal(await pending, null)
    else await assert.rejects(pending, { code: "recording_failed" })
    assert.equal(await readFile(otherPath, "utf8"), "已有文件")
  }
})

test("录屏取消、异常、文件过大或返回了其他路径均不留暂存文件", async (t) => {
  for (const mode of ["cancel", "error", "large", "wrongPath"] as const) {
    const { provider, files, entries } = await fixture(
      t,
      controlled(async ({ path }) => {
        if (mode === "cancel") return null
        if (mode === "error") throw new Error(path)
        if (mode === "wrongPath") return { ...metadata, path: path + ".other", sizeBytes: 3 }
        await writeFile(path, "bad")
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
