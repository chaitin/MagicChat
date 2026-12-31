import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"
import { runInNewContext } from "node:vm"
import ts from "typescript"

async function harness(
  platform: "linux" | "windows",
  plan: (callback: (error: any, stdout: string) => void) => void,
  environment: Record<string, string> = {},
) {
  const filename = platform === "linux" ? "rtc-linux-screen-picker" : "rtc-windows-screen-picker"
  const source = await readFile(new URL("../src/main/" + filename + ".ts", import.meta.url), "utf8")
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports: any = {}
  const calls: any[] = []
  runInNewContext(code, {
    exports,
    Buffer,
    process: { platform: platform === "linux" ? "linux" : "win32", pid: 42, env: environment },
    require(name: string) {
      if (name === "node:child_process")
        return {
          execFile: (executable: string, args: any[], options: any, callback: any) => {
            calls.push({ executable, args, options })
            plan(callback)
          },
        }
      if (name === "node:fs") return { existsSync: () => true }
      if (name === "node:path") return { join: (...parts: string[]) => parts.join("/") }
      throw new Error(name)
    },
  })
  return { exports, calls }
}

for (const platform of ["linux", "windows"] as const) {
  test(platform + ": selects a window handle and abort ignores late output", async () => {
    const h = await harness(platform, (callback) =>
      callback(
        null,
        platform === "linux" ? "xwininfo: Window id: 123 test" : '{"kind":"window","id":123}',
      ),
    )
    const select =
      h.exports[platform === "linux" ? "selectX11ScreenSource" : "selectWindowsScreenSource"]
    assert.equal((await select(new AbortController().signal)).id, 123)
    assert.equal(h.calls.length, 1)
    const cancelled = new AbortController()
    cancelled.abort()
    assert.equal(await select(cancelled.signal), undefined)
    assert.equal(h.calls.length, 1)
    let respond!: (error: any, output: string) => void
    const late = await harness(platform, (callback) => {
      respond = callback
    })
    const pendingController = new AbortController()
    const pending = late.exports[
      platform === "linux" ? "selectX11ScreenSource" : "selectWindowsScreenSource"
    ](pendingController.signal)
    pendingController.abort()
    respond(
      null,
      platform === "linux" ? "xwininfo: Window id: 123 test" : '{"kind":"window","id":123}',
    )
    assert.equal(await pending, undefined)
  })

  test(platform + ": malformed picker output is reported as a failure", async () => {
    const h = await harness(platform, (callback) =>
      callback(null, platform === "windows" ? '{"cancelled":"false"}' : "invalid output"),
    )
    const select =
      h.exports[platform === "linux" ? "selectX11ScreenSource" : "selectWindowsScreenSource"]
    await assert.rejects(select(new AbortController().signal), /窗口选择失败/)
  })
}
test("X11 selection is not advertised in a Wayland session", async () => {
  const x11 = await harness("linux", () => {}, { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" })
  assert.equal(x11.exports.supportsX11ScreenPicker(), true)
  const wayland = await harness("linux", () => {}, { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" })
  assert.equal(wayland.exports.supportsX11ScreenPicker(), false)
})
