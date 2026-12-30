import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import ts from "typescript"
import * as auth from "../src/shared/auth.ts"
import * as desktop from "../src/shared/desktop.ts"

// 只替换全局按键服务，不注册实际系统快捷键，不启动任何采集。
const code = ts.transpileModule(
  readFileSync(new URL("../src/main/shortcut-manager.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

function fixture(occupied?: string) {
  const keys = new Map<string, () => void>()
  const globalShortcut = {
    register(key: string, action: () => void) {
      if (key === occupied || keys.has(key)) return false
      keys.set(key, action)
      return true
    },
    unregister(key: string) {
      keys.delete(key)
    },
    unregisterAll() {
      keys.clear()
    },
  }
  const mod = {} as typeof import("../src/main/shortcut-manager.ts")
  new Function("exports", "require", code)(mod, (id: string) => {
    if (id === "electron") return { globalShortcut }
    if (id === "../shared/auth") return auth
    if (id === "../shared/desktop") return desktop
    throw Error("意外依赖：" + id)
  })
  const events: string[] = []
  const manager = new mod.ShortcutManager(
    () => events.push("唤出"),
    async () => {
      events.push("截图")
    },
    async () => {
      events.push("录屏")
    },
  )
  return { manager, keys, events, toggle: mod.toggleRecordingShortcut }
}

test("录屏独立注册，录入时暂停，改键后旧键释放，退出注销全部键", () => {
  const { manager, keys, events } = fixture()
  manager.update(desktop.DEFAULT_SHORTCUTS)
  keys.get("Alt+R")!()
  keys.get("Alt+S")!()
  assert.deepEqual(events, ["录屏", "截图"])
  manager.setRecording(true)
  assert.equal(keys.size, 0)
  manager.update({ ...desktop.DEFAULT_SHORTCUTS, recordScreen: "Control+Shift+Q" })
  assert.equal(keys.size, 0)
  manager.setRecording(false)
  assert.ok(!keys.has("Alt+R"))
  keys.get("Control+Shift+Q")!()
  assert.deepEqual(events, ["录屏", "截图", "录屏"])
  manager.close()
  assert.equal(keys.size, 0)
})

test("启动及结束快捷键录入时截图键被占用，不会一并丢失已设置的录屏键", () => {
  const { manager, keys, events } = fixture("Alt+S")
  manager.initialize({ ...desktop.DEFAULT_SHORTCUTS, recordScreen: "Control+Shift+Q" })
  keys.get("Control+Shift+Q")!()
  manager.setRecording(true)
  assert.throws(() => manager.setRecording(false), { code: "shortcut_unavailable" })
  keys.get("Control+Shift+Q")!()
  assert.deepEqual(events, ["录屏", "录屏"])
  manager.close()
})

test("录屏键冲突或注册失败，保留之前的快捷键", () => {
  const { manager, keys } = fixture("Alt+T")
  manager.update(desktop.DEFAULT_SHORTCUTS)
  for (const recordScreen of ["Alt+S", "Alt+J", "CommandOrControl+F", "alt+s"])
    assert.throws(() => manager.update({ ...desktop.DEFAULT_SHORTCUTS, recordScreen }), {
      code: "duplicate_shortcut",
    })
  assert.throws(() => manager.update({ ...desktop.DEFAULT_SHORTCUTS, recordScreen: "R" }), {
    code: "invalid_shortcut",
  })
  assert.throws(() => manager.update({ ...desktop.DEFAULT_SHORTCUTS, recordScreen: "Alt+T" }), {
    code: "shortcut_unavailable",
  })
  assert.deepEqual([...keys.keys()], ["Alt+J", "Alt+S", "Alt+R"])
  assert.equal(manager.getSettings().recordScreen, "Alt+R")
})

test("启动时系统占用默认录屏键，仍能使用原来的全局快捷键并重新绑定", () => {
  const { manager, keys } = fixture("Alt+R")
  manager.initialize({ ...desktop.DEFAULT_SHORTCUTS, screenshot: "Alt+P" })
  assert.deepEqual([...keys.keys()], ["Alt+J", "Alt+P"])
  assert.equal(manager.getSettings().recordScreen, "")
  manager.update({ ...manager.getSettings(), recordScreen: "Alt+T" })
  assert.ok(keys.has("Alt+T"))
  assert.throws(
    () =>
      manager.update({
        ...manager.getSettings(),
        recordScreen: process.platform === "darwin" ? "Command+F" : "Control+F",
      }),
    { code: "duplicate_shortcut" },
  )
})

test("只有空闲且支持录屏才起录；首帧和保存期间忽略按键，录制中使用当前停止令牌", async () => {
  const { toggle } = fixture()
  const events: string[] = []
  let value: desktop.ScreenCaptureState = { recordingAvailable: false, busy: null }
  const press = () =>
    toggle({ state: () => value, stopRecording: (token) => events.push(token) }, async () =>
      events.push("开始"),
    )
  await press()
  value = { recordingAvailable: true, busy: null }
  await press()
  value = { ...value, busy: "screenshot" }
  await press()
  value = { ...value, busy: "recording" }
  await press()
  value = { ...value, stopToken: "本次停止" }
  await press()
  value = { ...value, stopToken: undefined }
  await press()
  assert.deepEqual(events, ["开始", "本次停止"])
})
