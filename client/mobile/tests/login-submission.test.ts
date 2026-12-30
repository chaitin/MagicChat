import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

test("在渲染更新前拒绝重复登录命令；异常后允许手动重试，不自动重放", async () => {
  const src = readFileSync(
    new URL("../src/application/session/use-account-owner.ts", import.meta.url),
    "utf8",
  )
  const ast = ts.createSourceFile("owner.ts", src, ts.ScriptTarget.Latest, true)
  let body = ""
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "run") body = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(body)
  const pending = { current: null }
  const code = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const run = runInNewContext(code + "\nrun", {
    pending,
    manager: { current: () => null },
    ready: true,
    session: null,
    signals: null,
    AbortController,
    bind() {},
    publish() {},
    sdkFailureMessage: () => "失败",
  })
  const done = Promise.withResolvers<void>()
  let calls = 0
  const first = run(() => {
    calls++
    return done.promise
  })
  assert.equal(
    await run(() => {
      calls++
    }),
    false,
  )
  done.reject(Error("network"))
  assert.equal(await first, false)
  assert.equal(calls, 1)
  assert.equal(pending.current, null)
  assert.equal(
    await run(async () => {
      calls++
    }),
    true,
  )
  assert.equal(calls, 2)
})
