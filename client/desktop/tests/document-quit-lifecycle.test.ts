import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function fixture() {
  const source = ts.createSourceFile(
    "main.ts",
    readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  )
  let beforeQuit = "",
    quit = "",
    close = ""
  const registrations: string[] = []
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "beforeQuit") beforeQuit = node.getText(source)
    if (ts.isFunctionDeclaration(node) && node.name?.text === "quitApp") quit = node.getText(source)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiver = node.expression.expression.getText(source)
      const event = node.arguments[0]
      if (event && ts.isStringLiteral(event)) {
        if (receiver === "app" && event.text === "before-quit" && node.expression.name.text !== "off")
          registrations.push(node.getText(source))
        if (receiver === "window" && event.text === "close") close = node.getText(source)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(quit && close)
  assert.equal(registrations.length, 3)
  let allowed = false,
    hidden = 0,
    destroyed = 0,
    trayDestroyed = 0,
    disposed = 0
  const window = new EventEmitter() as EventEmitter & { hide(): void }
  window.hide = () => {
    hidden++
  }
  const event = () => ({
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
  })
  const app = new EventEmitter() as EventEmitter & { quit(): void }
  const closeWindow = () => {
    const e = event()
    window.emit("close", e)
    if (!e.defaultPrevented) destroyed++
  }
  app.quit = () => {
    const e = event()
    app.emit("before-quit", e)
    if (!e.defaultPrevented) closeWindow()
  }
  const cleanup = () => {
    disposed++
  }
  const runtime: any = {
    app,
    window,
    exports: {},
    documentWorkspace: { canClose: () => allowed, closeAll: cleanup },
    meetingWindow: { canQuit: () => true, closeAll() {} },
    meetingSettings: { close: cleanup },
    disposeRTCSystemLifecycle: cleanup,
    clearUnreadAttention: cleanup,
    shortcuts: { close: cleanup },
    screenshot: { close: cleanup },
    screenshotProvider: { close: cleanup },
    stopDesktopWatch() {},
    stopSnapKitWatch: undefined,
    onChatDocumentGone: undefined,
    selectedMessageFiles: { discardRecordings() {} },
    mediaPreview: { close: cleanup },
    auth: { close: cleanup },
    saveNormalSize() {},
    tray: {
      destroy: () => {
        trayDestroyed++
      },
    },
  }
  const code = ts.transpileModule(
    `let isQuitting=false, waitingForCleanup=false; ${beforeQuit}; ${quit}; ${close}; ${registrations.join(";\n")}; exports.quitApp=quitApp;`,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  runInNewContext(code, runtime)
  return {
    quit: runtime.exports.quitApp as () => void,
    nativeQuit: () => app.quit(),
    closeWindow,
    allow: () => {
      allowed = true
    },
    state: () => ({ hidden, destroyed, trayDestroyed, disposed }),
  }
}

for (const entry of ["quit", "nativeQuit"] as const) {
  test(`cancelling ${entry} keeps tray, runtime and subsequent close-to-tray behavior`, () => {
    const f = fixture()
    f[entry]()
    assert.deepEqual(f.state(), { hidden: 0, destroyed: 0, trayDestroyed: 0, disposed: 0 })
    f.closeWindow()
    assert.deepEqual(f.state(), { hidden: 1, destroyed: 0, trayDestroyed: 0, disposed: 0 })
    f.allow()
    f[entry]()
    assert.deepEqual(f.state(), { hidden: 1, destroyed: 1, trayDestroyed: 1, disposed: 8 })
  })
}
