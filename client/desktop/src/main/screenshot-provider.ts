import { randomUUID } from "node:crypto"
import { writeSync } from "node:fs"
import { createRequire } from "node:module"
import type { RecordingSession, SnapKit } from "@chaitin/snapkit"
import { AuthFailure } from "../shared/auth.ts"
import type { ScreenCaptureState } from "../shared/desktop"
import type { SelectedMessageFileStore } from "./message-files/selected-message-file-store"

// 联调时允许只支持截图的旧 SDK；录屏签名直接复用正式包的类型。
type ScreenKit = Pick<SnapKit, "init" | "capture"> &
  Partial<Pick<SnapKit, "capabilities" | "startRecording" | "previewRecording">>
export type ScreenshotSDK = {
  version: string
  createSnapKit(): ScreenKit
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
  BUSY: "已有截图或录屏正在进行",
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
  {
    nativeWarmup = false,
    onStateChange,
  }: {
    nativeWarmup?: boolean
    onStateChange?: (state: ScreenCaptureState) => void
  } = {},
) {
  let closed = false
  let active: AbortController | undefined
  let onIdle: (() => void) | undefined
  let current: ScreenKit | AuthFailure | undefined
  let recordingAvailable = false
  let recordingDone: Promise<void> | undefined
  let live: { token: string; session: RecordingSession } | undefined
  const state = (): ScreenCaptureState => ({
    recordingAvailable,
    busy: recordingDone ? "recording" : active ? "screenshot" : null,
    stopToken: live?.token,
  })
  function notify() {
    if (closed || !onStateChange) return
    try {
      onStateChange(state())
    } catch {
      // 页面卸载时的 UI 通知失败不能阻止 SDK 完成或丢失临时文件的所有权。
      console.warn("无法同步截图和录屏状态")
    }
  }
  function finish() {
    active = undefined
    recordingDone = undefined
    notify()
    const callback = onIdle
    onIdle = undefined
    callback?.()
  }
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
      try {
        recordingAvailable =
          typeof kit.startRecording === "function" &&
          typeof kit.previewRecording === "function" &&
          kit.capabilities?.().recording === true
      } catch {
        // 可选的录屏能力探测失败不影响截图。
        recordingAvailable = false
      }
      notify()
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
    state,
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
        notify()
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
        finish()
      }
    },
    async record(
      files: Pick<SelectedMessageFileStore, "recordVideo">,
      targetId = "",
      conversationId = "",
    ) {
      if (closed) return null
      if (active) throw new AuthFailure("screenshot_busy", messages.BUSY)
      const kit = current
      if (
        !recordingAvailable ||
        !kit ||
        kit instanceof AuthFailure ||
        !kit.startRecording ||
        !kit.previewRecording
      ) {
        throw new AuthFailure("recording_unavailable", "当前截图组件或系统不支持录屏")
      }
      const startRecording = kit.startRecording.bind(kit)
      const preview = kit.previewRecording.bind(kit)
      const controller = new AbortController()
      active = controller
      const { signal } = controller
      let settled!: () => void
      recordingDone = new Promise<void>((resolve) => {
        settled = resolve
      })
      try {
        notify()
        return await files.recordVideo(
          targetId,
          conversationId,
          signal,
          async (path) => {
            const session = await startRecording({
              path,
              signal,
              locale: "zh-CN",
              countdownSec: 0,
            })
            if (!session) return null
            // 首帧前不允许保存；撤销与开录并发时仍要等待原生清理完成。
            if (!signal.aborted) {
              live = { token: randomUUID(), session }
              signal.addEventListener(
                "abort",
                () => {
                  live = undefined
                  notify()
                },
                { once: true },
              )
              notify()
            }
            try {
              // 控制条、菜单栏和宿主按钮均由这一个入口交付结果。
              return await session.finished
            } finally {
              live = undefined
            }
          },
          async (video, canSend) => {
            // 预览期间保持互斥和取消信号，但不再暴露已结束会话的停止按钮。
            notify()
            if (signal.aborted) return false
            // 全局快捷键不绑定后台会话，预览仅能保存。不能把返回值当成会话授权。
            const inChat = !!targetId && !!conversationId
            try {
              const choice = await preview(video, {
                locale: "zh-CN",
                signal,
                actionLabel: inChat && canSend ? "去发送" : undefined,
              })
              return inChat && !signal.aborted && choice === "action"
            } catch {
              throw new AuthFailure("recording_preview_failed", "无法打开录屏预览，请重试")
            }
          },
        )
      } catch (error) {
        if (signal.aborted) return null
        if (error instanceof AuthFailure) throw error
        const code = error instanceof Error && "code" in error ? String(error.code) : ""
        if (code === "CANCELLED") return null
        if (code === "BUSY") throw new AuthFailure("screenshot_busy", messages.BUSY)
        if (code === "PERMISSION_DENIED")
          throw new AuthFailure("recording_permission_denied", messages.PERMISSION_DENIED)
        if (code === "OUTPUT_FAILED")
          throw new AuthFailure("recording_output_failed", "无法保存录屏，请检查磁盘空间和写入权限")
        if (code === "UNAVAILABLE")
          throw new AuthFailure("recording_unavailable", "系统录屏服务或停止控制条不可用")
        throw new AuthFailure("recording_failed", "录屏失败，请检查系统权限和显示器状态")
      } finally {
        settled()
        finish()
      }
    },
    stopRecording(token: string) {
      if (!live || live.token !== token || closed) return
      // stop() 返回同一个 finished，不从停止 IPC 再交付一次视频。
      try {
        void live.session.stop()
      } catch {
        throw new AuthFailure("recording_stop_failed", "停止录屏失败，请使用录屏控制条结束")
      }
      live = undefined
      notify()
    },
    cancelRecording() {
      if (recordingDone) active?.abort()
    },
    whenIdle(callback: () => void) {
      if (closed) return
      if (active) onIdle = callback
      else callback()
    },
    cancel() {
      active?.abort()
      return recordingDone
    },
    close() {
      closed = true
      onIdle = undefined
      active?.abort()
      current = undefined
      return recordingDone
    },
  }
}
