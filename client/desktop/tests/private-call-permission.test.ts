import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function fixture() {
  const source = ts.createSourceFile(
    "media-host.ts",
    readFileSync(new URL("../src/main/sdk/media-host.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  )
  let gate = ""
  const handlers: Record<string, string> = {}
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "mayUseMic")
      gate = node.getText(source)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text
      const handler = node.arguments[0]?.getText(source)
      if (name.startsWith("setPermission") && handler?.includes("mayUseMic"))
        handlers[name] = handler
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(gate && handlers.setPermissionCheckHandler && handlers.setPermissionRequestHandler)
  const state = { call: false, destroyed: false, focused: true, url: "file:///app/index.html" }
  const contents = { getURL: () => state.url }
  const win = {
    webContents: contents,
    isDestroyed: () => state.destroyed,
    isFocused: () => state.focused,
  }
  const context: any = {
    exports: {},
    Date,
    isolatedTest: true,
    closed: false,
    blocked: false,
    mic: undefined,
    systemServices: false,
    pageURL: "file:///app/index.html",
    main: () => win,
    privateCallMicrophone: () => state.call,
  }
  const code = ts.transpileModule(
    `${gate}\nexport const check = ${handlers.setPermissionCheckHandler};\nexport const request = ${handlers.setPermissionRequestHandler};`,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  runInNewContext(code, context)
  const check = (wc = contents, details = { mediaType: "audio", isMainFrame: true }) =>
    context.exports.check(wc, "media", "file://", details)
  const request = (wc = contents, details = { mediaTypes: ["audio"], isMainFrame: true }) => {
    let result: boolean | undefined
    context.exports.request(
      wc,
      "media",
      (allowed: boolean) => {
        result = allowed
      },
      details,
    )
    return result
  }
  return { state, context, contents, check, request }
}

test("private-call audio permissions follow the current effect in the main frame", () => {
  const f = fixture()
  assert.equal(f.check(), false)
  assert.equal(f.request(), false)
  f.state.call = true
  f.state.focused = false
  assert.equal(f.check(), true)
  assert.equal(f.request(), true)
  f.state.call = false
  assert.equal(f.check(), false)
  assert.equal(f.request(), false)
})

test("a call cannot authorize another window, subframe, camera or mixed media request", () => {
  const f = fixture()
  f.state.call = true
  const other = { getURL: () => f.state.url }
  assert.equal(f.check(other), false)
  assert.equal(f.request(other), false)
  assert.equal(f.check(f.contents, { mediaType: "audio", isMainFrame: false }), false)
  assert.equal(f.request(f.contents, { mediaTypes: ["audio"], isMainFrame: false }), false)
  assert.equal(f.check(f.contents, { mediaType: "video", isMainFrame: true }), false)
  for (const mediaTypes of [["video"], ["audio", "video"], []])
    assert.equal(f.request(f.contents, { mediaTypes, isMainFrame: true }), false)
  f.state.url = "https://untrusted.invalid"
  assert.equal(f.check(), false)
  assert.equal(f.request(), false)
})

test("closing, blocking or destroying the main window revokes call microphone access", () => {
  for (const property of ["closed", "blocked", "destroyed"]) {
    const f = fixture()
    f.state.call = true
    if (property === "destroyed") f.state.destroyed = true
    else f.context[property] = true
    assert.equal(f.check(), false)
    assert.equal(f.request(), false)
  }
})

test("voice transcription retains its focused, expiring lease and remains disabled in isolation", () => {
  const f = fixture()
  f.context.mic = { signal: new AbortController().signal, deadline: Date.now() + 10000 }
  assert.equal(f.check(), false)
  f.context.isolatedTest = false
  assert.equal(f.check(), true)
  f.state.focused = false
  assert.equal(f.check(), false)
  f.state.focused = true
  f.context.mic.deadline = 0
  assert.equal(f.check(), false)
})
