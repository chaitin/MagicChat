import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

const code = ts.transpileModule(
  readFileSync(new URL("../src/preload/meeting-capture.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

test("the host supplies legacy window controls until page chrome is ready, and restores them if it disappears", async () => {
  class Element {
    id = ""
    hidden = false
    textContent = ""
    title = ""
    children: Element[] = []
    attributes = new Map<string, string>()
    events = new Map<string, () => void>()
    append(child: Element) {
      this.children.push(child)
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value)
    }
    addEventListener(name: string, fn: () => void) {
      this.events.set(name, fn)
    }
  }
  const classes = new Set<string>()
  const root = Object.assign(new Element(), {
    classList: {
      contains: (name: string) => classes.has(name),
      toggle: (name: string, enabled: boolean) =>
        enabled ? classes.add(name) : classes.delete(name),
    },
  })
  const events = new Map<string, () => void>()
  const calls: unknown[][] = []
  let changed = () => {},
    disconnected = false,
    fail = false
  runInNewContext(code, {
    exports: {},
    process: { argv: ["--magicmeet-capture-channel=meeting-test"] },
    window: { addEventListener: (name: string, fn: () => void) => events.set(name, fn) },
    document: { documentElement: root, createElement: () => new Element() },
    MutationObserver: class {
      constructor(fn: () => void) {
        changed = fn
      }
      observe() {}
      disconnect() {
        disconnected = true
      }
    },
    require(name: string) {
      assert.equal(name, "electron")
      return {
        contextBridge: { exposeInMainWorld() {} },
        ipcRenderer: {
          invoke: async (...args: unknown[]) => {
            calls.push(args)
            if (fail) throw new Error("unavailable")
          },
        },
      }
    },
  })
  events.get("DOMContentLoaded")!()
  const controls = root.children[0]!
  assert.equal(controls.attributes.get("aria-label"), "会议窗口控件")
  assert.equal(controls.hidden, false)
  assert.equal(classes.has("magicchat-host-window-controls"), true)
  for (const [i, action] of ["minimize", "maximize", "close"].entries()) {
    controls.children[i + 1]!.events.get("click")!()
    assert.deepEqual(calls.at(-1), ["meeting-test:window", action])
  }
  classes.add("mm-desktop-host")
  changed()
  assert.equal(controls.hidden, true)
  assert.equal(classes.has("magicchat-host-window-controls"), false)
  // Mini playback retains this declaration even though its page toolbar hides.
  changed()
  assert.equal(controls.hidden, true)
  classes.delete("mm-desktop-host")
  changed()
  assert.equal(controls.hidden, false)
  fail = true
  controls.children[1]!.events.get("click")!()
  await Promise.resolve()
  assert.equal(controls.children[0]!.textContent, "窗口操作失败，请重试")
  events.get("unload")!()
  assert.equal(disconnected, true)
})
