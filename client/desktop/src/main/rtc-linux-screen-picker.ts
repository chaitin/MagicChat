import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import type { NativeScreenSelection } from "./rtc-native-screen-picker"

export function supportsX11ScreenPicker() {
  return (
    process.platform === "linux" &&
    !!process.env.DISPLAY &&
    process.env.XDG_SESSION_TYPE !== "wayland" &&
    !process.env.WAYLAND_DISPLAY &&
    existsSync("/usr/bin/xwininfo")
  )
}

export function selectX11ScreenSource(
  signal: AbortSignal,
): Promise<NativeScreenSelection | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    // xwininfo grabs the pointer and maps a real window click to its X11 ID.
    execFile(
      "/usr/bin/xwininfo",
      ["-int"],
      { signal, env: { ...process.env, LC_ALL: "C" }, maxBuffer: 65536 },
      (error, stdout) => {
        if (signal.aborted) return resolve(undefined)
        if (error) return reject(new Error("窗口选择失败，请使用预览卡片选择"))
        const id = Number(/Window id:\s+(\d+)/.exec(stdout)?.[1])
        if (!Number.isSafeInteger(id) || id <= 0)
          return reject(new Error("窗口选择失败，请使用预览卡片选择"))
        resolve({ kind: "window", id })
      },
    )
  })
}
