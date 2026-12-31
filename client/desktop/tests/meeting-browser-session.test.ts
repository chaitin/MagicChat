import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

const code = ts.transpileModule(
  await readFile(new URL("../src/main/meeting-browser-session.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function fixture() {
  const exports: any = {}
  let id = 0
  runInNewContext(code, {
    exports,
    require(name: string) {
      if (name === "node:crypto") return { randomUUID: () => String(++id) }
      if (name === "electron")
        return {
          session: {
            fromPartition: () => ({
              setPermissionRequestHandler() {},
              setPermissionCheckHandler() {},
              webRequest: { onBeforeSendHeaders() {} },
              clearStorageData: async () => {},
            }),
          },
        }
      throw new Error(name)
    },
  })
  return exports.acquireMeetingBrowser
}

test("a visible meeting waits for the same account's login warmup, without blocking another account", async () => {
  const acquire = fixture()
  const settings = acquire("alice", "https://meet.example")
  const meeting = acquire("alice", "https://meet.example")
  const other = acquire("bob", "https://meet.example")
  const ready = deferred<void>()
  settings.shareInitialization(ready.promise)
  let resumed = false
  const waiting = meeting.waitForInitialization().then(() => {
    resumed = true
  })
  await other.waitForInitialization()
  assert.equal(resumed, false)
  ready.resolve()
  await waiting
  assert.equal(resumed, true)
  settings.release()
  meeting.release()
  other.release()
})

test("a failed warmup releases the visible window to retry through its normal login flow", async () => {
  const acquire = fixture()
  const settings = acquire("alice", "https://meet.example")
  const meeting = acquire("alice", "https://meet.example")
  const ready = deferred<void>()
  settings.shareInitialization(ready.promise)
  const waiting = meeting.waitForInitialization()
  ready.reject(new Error("warmup failed"))
  await waiting
  await meeting.waitForInitialization()
  settings.release()
  meeting.release()
})
