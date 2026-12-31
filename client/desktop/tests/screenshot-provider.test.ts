import assert from "node:assert/strict"
import { statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import test from "node:test"
import {
  createScreenshotProvider,
  loadInstalledSnapKit,
  startShortcutTrace,
  type ScreenshotSDK,
} from "../src/main/screenshot-provider.ts"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixtures() {
  const calls: string[] = []
  const kit: ReturnType<ScreenshotSDK["createSnapKit"]> = {
    async init() {
      calls.push("init")
    },
    async capture(options) {
      calls.push(options?.output ?? "png")
      return null
    },
  }
  const sdk = { version: "0.5.4", createSnapKit: () => kit }
  return { kit, sdk, calls }
}

test("真实加载当前架构的原生绑定，核对 SDK、构建来源与 ABI，不触发读屏", () => {
  const require = createRequire(import.meta.url)
  const root = path.dirname(require.resolve("@chaitin/snapkit"))
  const target =
    process.platform === "darwin" ? "darwin-universal" : process.platform + "-" + process.arch
  const { snapkitBuild } = require(path.join(root, "package.json"))
  assert.ok(snapkitBuild.targets.includes(target))
  const binding = require(path.join(root, "native", "snapkit-" + target + ".node"))
  const sdk = loadInstalledSnapKit()
  const pinned = require("../package.json").dependencies["@chaitin/snapkit"]
  assert.ok(pinned.endsWith("/v" + sdk.version + "/chaitin-snapkit-" + sdk.version + ".tgz"))
  assert.equal(binding.version(), sdk.version)
  assert.equal(binding.apiVersion(), 5)
  assert.equal(binding.buildId(), snapkitBuild.source)
  for (const method of [
    "init",
    "captureWithActions",
    "cancel",
    "pumpEvents",
    "hasPins",
    "beginRecording",
    "recordingAvailable",
  ]) {
    assert.equal(typeof binding.Engine.prototype[method], "function", method)
  }
  const kit = sdk.createSnapKit()
  assert.equal(typeof kit.capture, "function")
  assert.equal(typeof kit.capabilities?.().recording, "boolean")
  assert.equal(typeof kit.startRecording, "function")
  assert.equal(typeof kit.previewRecording, "function")
  for (const asset of [
    "main.cjs",
    "preload.cjs",
    "index.html",
    "preview.css",
    "preview.js",
    "export.cjs",
    "source.cjs",
    "webm.cjs",
  ]) {
    assert.ok(statSync(path.join(root, "preview", asset)).size > 0, asset)
  }
})

test("升级兼容版本仍开启中文提示；无普通输出时不重放", async () => {
  for (const version of ["0.3.3", "0.5.0", "0.5.1", "0.5.2", "0.5.4"]) {
    const { kit, sdk, calls } = fixtures()
    kit.capture = async (options) => {
      assert.ok(options?.signal instanceof AbortSignal)
      const { signal, ...rest } = options
      assert.equal(signal.aborted, false)
      assert.deepEqual(rest, { output: "clipboard", tooltips: true, locale: "zh-CN" })
      calls.push("capture")
      return null
    }
    await createScreenshotProvider(() => ({ ...sdk, version })).capture()
    assert.deepEqual(calls, ["init", "capture"])
  }
})

test("同步加载或异步预热失败时仅报告初始化错误，不抓屏、不泄露内部路径", async () => {
  for (const failure of ["load", "init"]) {
    const { kit, sdk, calls } = fixtures()
    const fail = (): never => {
      throw new Error("内部路径")
    }
    kit.init = async () => fail()
    const provider = createScreenshotProvider(failure === "load" ? fail : () => sdk)
    await assert.rejects(provider.capture(), {
      code: "screenshot_snapkit_init_failed",
      message: "截图组件加载或初始化失败，请重启应用后重试",
    })
    assert.deepEqual(calls, [])
  }
})

test("联调更新等本次截图结束，宿主退出不重启", async () => {
  for (const closing of [false, true]) {
    const { kit, sdk } = fixtures()
    const finish = deferred<null>()
    kit.capture = () => finish.promise
    const provider = createScreenshotProvider(() => sdk)
    let restarts = 0
    const request = provider.capture()
    provider.whenIdle(() => {
      restarts++
    })
    assert.equal(restarts, 0)
    if (closing) provider.close()
    finish.resolve(null)
    await request
    assert.equal(restarts, closing ? 0 : 1)
  }
})

test("只预热一次，两次用户取消均视为正常返回", async () => {
  const { sdk, calls } = fixtures()
  const provider = createScreenshotProvider(() => sdk)
  await provider.capture()
  await provider.capture()
  assert.deepEqual(calls, ["init", "clipboard", "clipboard"])
})

for (const nativeWarmup of [false, true]) {
  test(
    (nativeWarmup ? "macOS" : "其他平台") + "：预热完成后，截图必须在当前回调内提交给 SDK",
    async () => {
      const { sdk, calls } = fixtures()
      const provider = createScreenshotProvider(() => sdk, { nativeWarmup })
      await new Promise<void>((resolve) => setImmediate(resolve))

      for (let i = 1; i <= 2; i++) {
        const stages: string[] = []
        const result = provider.capture((stage) => stages.push(stage))
        // 断言前不能 await，否则无法发现快捷键回调提前返回的回归。
        assert.deepEqual(stages, ["provider", "ready", "capture", "submitted"])
        assert.equal(calls.filter((call) => call === "clipboard").length, i)
        await result
      }
    },
  )
}

test("macOS：预热失败后不再使用临时句柄", async () => {
  const { sdk, kit, calls } = fixtures()
  kit.init = async () => {
    throw new Error("预热失败")
  }
  const provider = createScreenshotProvider(() => sdk, { nativeWarmup: true })
  await new Promise<void>((resolve) => setImmediate(resolve))
  await assert.rejects(provider.capture(), { code: "screenshot_snapkit_init_failed" })
  assert.deepEqual(calls, [])
})

test("macOS：按键时即交给 SDK 监听焦点，不等共享预热完成才提交", async () => {
  const { kit, sdk } = fixtures()
  const started = deferred<void>()
  const ready = deferred<void>()
  kit.init = () => {
    started.resolve()
    return ready.promise
  }
  let submitted = false
  kit.capture = async () => {
    submitted = true
    await ready.promise
    return null
  }
  const provider = createScreenshotProvider(() => sdk, { nativeWarmup: true })
  await started.promise
  const shot = provider.capture()
  assert.equal(submitted, true)
  await assert.rejects(provider.capture(), { code: "screenshot_busy" })
  ready.resolve()
  await shot
})

test("macOS 加载期间不排队：模块就绪后不能对另一个前台应用补发截图", async () => {
  const { sdk, calls } = fixtures()
  const loading = deferred<ScreenshotSDK>()
  const provider = createScreenshotProvider(() => loading.promise, { nativeWarmup: true })
  const shot = provider.capture()
  loading.resolve(sdk)
  await assert.rejects(shot, { code: "screenshot_starting" })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ["init"])
})

test("主进程诊断只写固定时序行，提交不包含用户等待或重复截图", async () => {
  const lines: string[] = []
  const record = (line: string) => {
    lines.push(line)
  }
  assert.equal(startShortcutTrace(false, record), undefined)
  const { kit, sdk, calls } = fixtures()
  const finish = deferred<null>()
  kit.capture = () => {
    calls.push("capture")
    return finish.promise
  }
  const provider = createScreenshotProvider(() => sdk)
  const mark = startShortcutTrace(true, record)!
  mark("unlocked")
  const result = provider.capture(mark)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const stages = ["shortcut", "unlocked", "provider", "ready", "capture", "submitted"]
  assert.equal(lines.length, stages.length)
  for (const [index, line] of lines.entries()) {
    const prefix = "[SnapKit:host] stage=" + stages[index] + " total_us="
    assert.ok(line.startsWith(prefix))
    assert.match(line.slice(prefix.length), /^[0-9]+\n$/)
  }
  finish.resolve(null)
  await result
  assert.deepEqual(calls, ["init", "capture"])
  assert.equal(lines.length, stages.length)
})

test("诊断输出失败不会中断快捷键或提前释放原生会话", async () => {
  const fail = (): never => {
    throw new Error("诊断管道已关闭")
  }
  const mark = startShortcutTrace(true, fail)!
  mark("unlocked")
  const { kit, sdk } = fixtures()
  const submitted = deferred<AbortSignal>()
  const finish = deferred<null>()
  kit.capture = (options) => {
    submitted.resolve(options!.signal!)
    return finish.promise
  }
  const provider = createScreenshotProvider(() => sdk)
  const shot = provider.capture((stage) => {
    if (stage === "submitted") fail()
  })
  const signal = await submitted.promise
  let idle = false
  provider.whenIdle(() => {
    idle = true
  })
  assert.equal(idle, false)
  await assert.rejects(provider.capture(), { code: "screenshot_busy" })
  provider.cancel()
  assert.ok(signal.aborted)
  finish.resolve(null)
  await shot
  assert.ok(idle)
})

test("拒绝授权和写剪贴板失败不重放，也不暴露原始异常", async () => {
  for (const code of [
    "PERMISSION_DENIED",
    "OUTPUT_FAILED",
    "BUSY",
    "UNAVAILABLE",
    "INCOMPATIBLE",
  ]) {
    const { kit, sdk, calls } = fixtures()
    kit.capture = async () => {
      throw Object.assign(new Error("内部路径"), { code })
    }
    const provider = createScreenshotProvider(() => sdk)
    await assert.rejects(
      provider.capture(),
      (err: unknown) =>
        err instanceof Error &&
        "code" in err &&
        err.code === "screenshot_" + code.toLowerCase() &&
        !err.message.includes("内部路径"),
    )
    assert.deepEqual(calls, ["init"])
  }
})

test("预热过程中锁屏、退出或再按快捷键，不产生迟到的截图", async () => {
  for (const action of ["cancel", "close"] as const) {
    const { sdk, calls } = fixtures()
    const loading = deferred<ScreenshotSDK>()
    const provider = createScreenshotProvider(() => loading.promise)
    const first = provider.capture()
    await assert.rejects(provider.capture(), { code: "screenshot_busy" })
    provider[action]()
    loading.resolve(sdk)
    await first
    assert.ok(!calls.includes("clipboard"))
    await provider.capture()
    assert.equal(calls.includes("clipboard"), action === "cancel")
  }
})

test("取消预热等待立即释放互斥，重试复用同一次初始化且不补发旧请求", async () => {
  const { sdk, kit, calls } = fixtures()
  const started = deferred<void>()
  const ready = deferred<void>()
  kit.init = async () => {
    calls.push("init")
    started.resolve()
    await ready.promise
  }
  const provider = createScreenshotProvider(() => sdk)
  const first = provider.capture()
  await started.promise
  provider.cancel()
  const state = await Promise.race([
    first.then(() => "cancelled"),
    new Promise((resolve) => setImmediate(resolve, "waiting")),
  ])
  assert.equal(state, "cancelled")
  const second = provider.capture()
  ready.resolve()
  await second
  assert.deepEqual(calls, ["init", "clipboard"])
})

test("编辑中取消由本次信号传递，后续调用不复用旧信号", async () => {
  const { kit, sdk } = fixtures()
  const started = deferred<AbortSignal>()
  const signals: AbortSignal[] = []
  kit.capture = async (options) => {
    const signal = options?.signal
    assert.ok(signal)
    signals.push(signal)
    if (signals.length === 1) {
      started.resolve(signal)
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      )
    }
    return null
  }
  const provider = createScreenshotProvider(() => sdk)
  const first = provider.capture()
  const signal = await started.promise
  provider.cancel()
  await first
  assert.ok(signal.aborted)
  await provider.capture()
  assert.equal(signals[1].aborted, false)
})
