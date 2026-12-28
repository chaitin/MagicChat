import { globalShortcut } from "electron"
import {
  DEFAULT_SHORTCUTS,
  type ScreenCaptureState,
  type ShortcutSettings,
} from "../shared/desktop"
import { AuthFailure } from "../shared/auth"

// 首帧前、保存或预览中都没有可用的停止令牌，重复按键不能开启第二个录制。
export async function toggleRecordingShortcut(
  capture: { state(): ScreenCaptureState; stopRecording(token: string): void },
  start: () => Promise<unknown>,
) {
  const { busy, stopToken, recordingAvailable } = capture.state()
  if (busy === "recording" && stopToken) capture.stopRecording(stopToken)
  else if (!busy && recordingAvailable) await start()
}

export class ShortcutManager {
  private settings: ShortcutSettings = { ...DEFAULT_SHORTCUTS }
  private suspended = false

  constructor(
    private readonly showWindow: () => void,
    private readonly takeScreenshot: () => Promise<void>,
    private readonly recordScreen: () => Promise<void>,
  ) {}

  initialize(settings: ShortcutSettings) {
    validateShortcutSettings(settings)
    this.settings = { ...settings }
    globalShortcut.unregisterAll()
    this.restore()
  }

  update(settings: ShortcutSettings) {
    validateShortcutSettings(settings)
    globalShortcut.unregisterAll()
    if (!this.register(settings).all) {
      globalShortcut.unregisterAll()
      if (!this.suspended) this.restore()
      throw new AuthFailure("shortcut_unavailable", "快捷键已被其他应用占用")
    }
    this.settings = { ...settings }
    if (this.suspended) globalShortcut.unregisterAll()
  }

  setRecording(recording: boolean) {
    if (recording === this.suspended) return
    this.suspended = recording
    globalShortcut.unregisterAll()
    if (!recording && !this.restore())
      throw new AuthFailure("shortcut_unavailable", "部分快捷键已被其他应用占用")
  }

  getSettings(): ShortcutSettings {
    return { ...this.settings }
  }

  close() {
    globalShortcut.unregisterAll()
  }

  // 启动和结束录入时独立恢复三个按键。某个键被系统占用不应令其余动作全部失效。
  private restore() {
    const result = this.register(this.settings)
    if (!result.recordingRegistered) this.settings.recordScreen = ""
    if (!result.all) console.warn("部分快捷键不可用，请在快捷键设置中重新选择")
    return result.all
  }

  private register(settings: ShortcutSettings) {
    const showWindowRegistered = globalShortcut.register(settings.showWindow, this.showWindow)
    const screenshotRegistered = globalShortcut.register(settings.screenshot, () => {
      void this.takeScreenshot().catch((error: unknown) => {
        console.warn("无法启动截图工具", error)
      })
    })
    const recordingRegistered =
      !settings.recordScreen ||
      globalShortcut.register(settings.recordScreen, () => {
        void this.recordScreen().catch(() => console.warn("无法启动或停止录屏"))
      })
    return {
      recordingRegistered,
      all: showWindowRegistered && screenshotRegistered && recordingRegistered,
    }
  }
}

function validateShortcutSettings(settings: ShortcutSettings) {
  if (
    !settings ||
    typeof settings.showWindow !== "string" ||
    typeof settings.screenshot !== "string" ||
    typeof settings.recordScreen !== "string" ||
    typeof settings.search !== "string" ||
    !validAccelerator(settings.showWindow) ||
    !validAccelerator(settings.screenshot) ||
    (settings.recordScreen !== "" && !validAccelerator(settings.recordScreen)) ||
    !validAccelerator(settings.search)
  ) {
    throw new AuthFailure("invalid_shortcut", "快捷键格式不正确")
  }
  const shortcuts = [
    settings.showWindow,
    settings.screenshot,
    settings.recordScreen,
    settings.search,
  ]
    .filter(Boolean)
    .map(normalize)
  if (new Set(shortcuts).size !== shortcuts.length) {
    throw new AuthFailure("duplicate_shortcut", "不同功能不能使用相同的快捷键")
  }
}

function validAccelerator(accelerator: string): boolean {
  if (!accelerator || accelerator.length > 64) return false
  const parts = accelerator.split("+")
  const modifiers = new Set(["alt", "shift", "control", "command", "commandorcontrol", "super"])
  const modifierCount = parts.filter((part) => modifiers.has(part.toLowerCase())).length
  return modifierCount >= 1 && modifierCount === parts.length - 1 && parts.every(Boolean)
}

function normalize(accelerator: string): string {
  return accelerator
    .toLowerCase()
    .replace("commandorcontrol", process.platform === "darwin" ? "command" : "control")
    .split("+")
    .sort()
    .join("+")
}
