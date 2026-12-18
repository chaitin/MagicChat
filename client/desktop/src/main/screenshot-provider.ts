import { writeSync } from "node:fs"
import { createRequire } from "node:module"
import type { SnapKit } from "@chaitin/snapkit"
import { AuthFailure } from "../shared/auth.ts"

export type ScreenshotSDK = {
  version: string
  createSnapKit(): Pick<SnapKit, "init" | "capture">
}

type TraceStage = "shortcut" | "unlocked" | "provider" | "ready" | "capture" | "submitted"
type Trace = (stage: TraceStage) => void

// 诊断管道可能先于应用关闭。丢弃诊断不能影响截图的互斥、取消与结果交付。
function safeTrace(record: Trace): Trace {
  let failed = false
  return (stage) => {
    if (failed) return
    try {
      record(stage)
    } catch {
      failed = true
    }
  }
}

// 与 SnapKit scripts/trace-macos.py 的白名单一致，不记录按键、窗口或截图内容。
export function startShortcutTrace(
  enabled: boolean,
  write: (line: string) => void = (line) => writeSync(2, line),
): Trace | undefined {
  if (!enabled) return
  const start = process.hrtime.bigint()
  const mark = safeTrace((stage) => {
    const elapsed = (process.hrtime.bigint() - start) / 1000n
    write("[SnapKit:host] stage=" + stage + " total_us=" + elapsed + "\n")
  })
  mark("shortcut")
  return mark
}

const messages: Record<string, string> = {
  BUSY: "已有截图正在进行",
  PERMISSION_DENIED: "请在系统设置中允许当前应用录制屏幕，然后重试",
  UNAVAILABLE: "系统截图服务不可用",
  OUTPUT_FAILED: "无法将截图写入剪贴板",
  CAPTURE_FAILED: "截图失败或显示器布局已改变，请重试",
  INCOMPATIBLE: "截图组件版本不匹配，请更新客户端",
}

// 原生绑定由 Electron 主进程加载，不进入渲染端构建。
export function loadInstalledSnapKit(): ScreenshotSDK {
  return createRequire(import.meta.url)("@chaitin/snapkit")
}

export function createScreenshotProvider(
  load: () => ScreenshotSDK | Promise<ScreenshotSDK> = loadInstalledSnapKit,
  { nativeWarmup = false } = {},
) {
  let closed = false
  let active: AbortController | undefined
  let onIdle: (() => void) | undefined
  let current: ReturnType<ScreenshotSDK["createSnapKit"]> | AuthFailure | undefined
  // 预热不阻塞宿主启动；失败时由下一次用户截图操作展示错误。
  const ready = Promise.resolve()
    .then(load)
    .then(async (sdk) => {
      if (closed) return
      const kit = sdk.createSnapKit()
      // macOS 新版在提交时记录前台应用和 Space，并在原生层共享正在进行的预热。
      const init = kit.init()
      if (nativeWarmup) current = kit
      await init
      if (closed) return
      current = kit
      console.info("[截图] SnapKit 已就绪", sdk.version)
    })
    .catch((error: unknown) => {
      const code = error instanceof Error && "code" in error ? error.code : "UNKNOWN"
      console.error("[截图] SnapKit 加载或初始化失败", code)
      current = new AuthFailure(
        "screenshot_snapkit_init_failed",
        "截图组件加载或初始化失败，请重启应用后重试",
      )
    })

  return {
    async capture(trace?: Trace): Promise<void> {
      const mark = trace && safeTrace(trace)
      mark?.("provider")
      if (closed) return
      if (active) throw new AuthFailure("screenshot_busy", messages.BUSY)
      if (nativeWarmup && !current) {
        throw new AuthFailure("screenshot_starting", "截图组件正在加载，请稍后重试")
      }
      const controller = new AbortController()
      active = controller
      try {
        // 即使 Promise 已完成，await 也会让出当前回调。热路径要在按键回调内直接提交。
        if (!current) {
          const cancelled = new Promise<void>((resolve) => {
            controller.signal.addEventListener("abort", () => resolve(), { once: true })
          })
          await Promise.race([ready, cancelled])
        }
        const kit = current
        if (!kit || controller.signal.aborted) return
        if (kit instanceof AuthFailure) throw kit
        mark?.("ready")
        try {
          mark?.("capture")
          const result = kit.capture({
            output: "clipboard",
            signal: controller.signal,
            tooltips: true,
            locale: "zh-CN",
          })
          mark?.("submitted")
          await result
        } catch (error) {
          const code = error instanceof Error && "code" in error ? String(error.code) : ""
          if (code === "CANCELLED") return
          const reason = Object.hasOwn(messages, code) ? code : "CAPTURE_FAILED"
          throw new AuthFailure("screenshot_" + reason.toLowerCase(), messages[reason])
        }
      } finally {
        active = undefined
        const callback = onIdle
        onIdle = undefined
        callback?.()
      }
    },
    whenIdle(callback: () => void) {
      if (closed) return
      if (active) onIdle = callback
      else callback()
    },
    cancel() {
      active?.abort()
    },
    close() {
      closed = true
      onIdle = undefined
      active?.abort()
      current = undefined
    },
  }
}
