import { execFile } from "node:child_process"

export type NativeScreenSelection = { kind: "window" | "screen"; id: number }

export function selectNativeScreenSource(
  executable: string,
  signal: AbortSignal,
): Promise<NativeScreenSelection | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    execFile(executable, { signal, encoding: "utf8", maxBuffer: 16384 }, (error, stdout) => {
      if (signal.aborted) return resolve(undefined)
      if (error) return reject(new Error("无法打开系统窗口选择器，请重试或使用预览卡片选择"))
      try {
        const selection = JSON.parse(stdout)
        if (selection.cancelled === true) return resolve(undefined)
        if (
          (selection.kind !== "window" && selection.kind !== "screen") ||
          !Number.isSafeInteger(selection.id) ||
          selection.id < 1
        )
          throw new Error("invalid selection")
        resolve({ kind: selection.kind, id: selection.id })
      } catch {
        reject(new Error("系统窗口选择失败，请重试"))
      }
    })
  })
}
