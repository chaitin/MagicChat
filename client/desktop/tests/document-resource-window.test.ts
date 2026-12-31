import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { documentWorkspacePath } from "../../shared/document-workspace.ts"
const code = ts.transpileModule(
  await readFile(new URL("../src/main/document-workspace.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText
function harness() {
  const windows: any[] = []
  class Window extends EventEmitter {
    destroyed = false
    shows = 0
    focuses = 0
    options: any
    constructor(options: any) {
      super()
      this.options = options
      windows.push(this)
    }
    isDestroyed() {
      return this.destroyed
    }
    show() {
      this.shows++
    }
    focus() {
      this.focuses++
    }
    getContentBounds() {
      return { width: 1100, height: 800 }
    }
    destroy() {
      this.destroyed = true
      this.emit("closed")
    }
  }
  const exports: any = {}
  runInNewContext(code, {
    exports,
    URL,
    JSON,
    Error,
    Promise,
    require(name: string) {
      if (name === "electron") return { BrowserWindow: Window }
      if (name.endsWith("document-workspace")) return { documentWorkspacePath }
      if (name === "node:crypto") return {}
      return {}
    },
  })
  const manager = new exports.DocumentWorkspace(() => null, "isolated-preload")
  const opened: any[] = []
  let pending: Promise<void> | undefined
  const original = exports.DocumentWorkspace.prototype.open
  exports.DocumentWorkspace.prototype.open = async function (credentials: any, input: any) {
    if (this.resourceWindow) {
      opened.push({ credentials, input, workspace: this })
      if (pending) await pending
      return null
    }
    return original.call(this, credentials, input)
  }
  exports.DocumentWorkspace.prototype.layout = () => null
  const credentials = {
    targetId: "account",
    serverUrl: "https://chat.test",
    userId: "alice",
    assertCurrent: async () => {},
    workspace: async () => ({}),
  }
  const input = {
    integrationId: "docs",
    resourceId: "one",
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  }
  return {
    manager,
    windows,
    opened,
    credentials,
    input,
    hold(value: Promise<void>) {
      pending = value
    },
  }
}
test("resource documents open in isolated windows and reuse only the same account and document", async () => {
  const h = harness()
  await h.manager.open(h.credentials, h.input)
  assert.equal(h.windows.length, 1)
  assert.equal(h.windows[0].options.webPreferences.nodeIntegration, false)
  assert.equal(h.opened[0].input.bounds.width, 1100)
  await h.manager.open(h.credentials, h.input)
  assert.equal(h.windows.length, 1)
  assert.equal(h.windows[0].focuses, 1)
  await h.manager.open(h.credentials, { ...h.input, resourceId: "two" })
  assert.equal(h.windows.length, 2)
  h.manager.closeAll()
  assert.ok(h.windows.every((w) => w.destroyed))
})
test("closing documents while a new resource loads cannot show a late window", async () => {
  const h = harness()
  let release!: () => void
  h.hold(new Promise<void>((resolve) => (release = resolve)))
  const opening = h.manager.open(h.credentials, h.input)
  await new Promise((resolve) => setImmediate(resolve))
  h.manager.closeAll()
  release()
  await assert.rejects(opening, /账号已切换/)
  assert.equal(h.windows[0].destroyed, true)
  assert.equal(h.windows[0].shows, 0)
})

test("an unsaved resource can cancel window close and application quit", async () => {
  const h = harness()
  await h.manager.open(h.credentials, h.input)
  const workspace = h.opened[0].workspace
  workspace.canClose = () => false
  const event = {
    prevented: false,
    preventDefault() {
      this.prevented = true
    },
  }
  h.windows[0].emit("close", event)
  assert.equal(event.prevented, true)
  assert.equal(h.manager.canClose(), false)
  workspace.canClose = () => true
  assert.equal(h.manager.canClose(), true)
  h.manager.closeAll()
})
