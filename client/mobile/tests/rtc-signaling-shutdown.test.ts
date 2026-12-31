import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

// Exercise the installed SDK method, including its request-queue and transport
// guards, rather than mocking the adapter's own shutdown implementation.
const source = ts.createSourceFile("SignalClient.ts", readFileSync(new URL("../node_modules/livekit-client/src/api/SignalClient.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true)
const client = source.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === "SignalClient") as ts.ClassDeclaration
const method = client.members.find((node) => ts.isMethodDeclaration(node) && node.name.getText(source) === "sendRequest")!
const code = ts.transpileModule(`export class Sender { ${method.getText(source)} }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function harness(disconnected = false, writer?: { write: (value: unknown) => Promise<void> }) {
  const errors: unknown[] = [], writes: unknown[] = []
  const exports: any = {}
  runInNewContext(code, { exports, canPassThroughQueue: () => true,
    SignalRequest: class { value: unknown; constructor(value: unknown) { this.value = value } toBinary() { writes.push(this.value); return new Uint8Array([1]) } },
  })
  const sender = new exports.Sender()
  Object.assign(sender, { queuedRequests: [], requestQueue: { flush: async () => {} },
    streamWriter: writer, isDisconnected: disconnected, log: { debug() {}, error: (...args: unknown[]) => errors.push(args) },
  })
  return { sender, errors, writes }
}

test("a retired connection's goodbye is a no-op after its signaling transport closes", async () => {
  for (const disconnected of [true, false]) {
    const h = harness(disconnected)
    await h.sender.sendRequest({ case: "leave" })
    assert.deepEqual(h.errors, [])
    assert.deepEqual(h.writes, [])
  }
})
test("shutdown still sends goodbye over a live transport and reports actual signaling failures", async () => {
  const h = harness(true, { write: async () => {} })
  await h.sender.sendRequest({ case: "leave" })
  assert.equal(h.writes.length, 1)
  assert.equal(h.errors.length, 0)
  const missing = harness()
  await missing.sender.sendRequest({ case: "offer" })
  assert.equal(missing.errors.length, 1)
  const failed = harness(false, { write: async () => { throw new Error("network") } })
  await failed.sender.sendRequest({ case: "leave" })
  assert.equal(failed.errors.length, 1)
})

test("data-channel closure defers classification until terminal takeover callbacks settle, preserving real errors", () => {
  const tree = ts.createSourceFile("RTCEngine.ts", readFileSync(new URL("../node_modules/livekit-client/src/room/RTCEngine.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true)
  const engine = tree.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === "RTCEngine") as ts.ClassDeclaration
  const handler = engine.members.find((node) => ts.isPropertyDeclaration(node) && node.name.getText(tree) === "handleDataChannelClose")!
  const script = ts.transpileModule(`export class Engine { ${handler.getText(tree)} }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  for (const terminal of ["closed", "disconnected", "pc-disconnected", "none"]) {
    const exports: any = {}, errors: unknown[] = []
    let flush = () => {}
    runInNewContext(script, { exports, DataChannelKind: { 0: "LOSSY" }, setTimeout: (callback: () => void, delay: number) => { assert.equal(delay, 250); flush = callback } })
    let connected = true
    const engine = new exports.Engine()
    Object.assign(engine, { _isClosed: false, client: { isDisconnected: false }, pcManager: { publisher: { getConnectionState: () => connected ? "connected" : "closed" } }, log: { error: (...args: unknown[]) => errors.push(args) } })
    engine.handleDataChannelClose(0)()
    assert.equal(errors.length, 0)
    if (terminal === "closed") engine._isClosed = true
    if (terminal === "disconnected") engine.client.isDisconnected = true
    if (terminal === "pc-disconnected") connected = false
    flush()
    assert.equal(errors.length, terminal === "none" ? 1 : 0)
  }
})

test("expired signaling authority closes recovery without a red-box error while real reconnect failures stay reported", async () => {
  const tree = ts.createSourceFile("RTCEngine.ts", readFileSync(new URL("../node_modules/livekit-client/src/room/RTCEngine.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true)
  const engine = tree.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === "RTCEngine") as ts.ClassDeclaration
  const method = engine.members.find((node) => ts.isMethodDeclaration(node) && node.name.getText(tree) === "resumeConnection")!
  const script = ts.transpileModule(`export class Engine { ${method.getText(tree)} }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  for (const reason of ["NotAllowed", "LeaveRequest", "Network"]) {
    const exports: any = {}, errors: unknown[] = []
    class ConnectionError extends Error { reason = reason }
    const error = new ConnectionError("reconnect stopped")
    runInNewContext(script, { exports, Error, ConnectionError, ConnectionErrorReason: { NotAllowed: "NotAllowed", LeaveRequest: "LeaveRequest" }, UnexpectedConnectionState: Error, SignalReconnectError: Error, EngineEvent: { Resuming: "resuming" } })
    const instance = new exports.Engine()
    Object.assign(instance, { url: "wss://example.test", token: "test-token", pcManager: {},
      setupSignalClientCallbacks() {}, emit() {}, client: { reconnect: async () => { throw error } },
      log: { info() {}, error: (...args: unknown[]) => errors.push(args) },
    })
    await assert.rejects(instance.resumeConnection())
    assert.equal(errors.length, reason === "Network" ? 1 : 0)
  }
})
