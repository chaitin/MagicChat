import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"
import { ACCOUNT_DATA_CHANNELS } from "../src/shared/account-data.ts"
import { DESKTOP_CHANNELS } from "../src/shared/desktop.ts"
import { createSubscriptionMultiplexer } from "../src/preload/subscription-multiplexer.ts"

const require = createRequire(import.meta.url)
const code = ts.transpileModule(
  readFileSync(new URL("../src/preload/index.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

function preload(platform: string, messaging = true) {
  const exposed: Record<string, any> = {}
  const requests: unknown[][] = []
  const ipc = Object.assign(new EventEmitter(), {
    invoke: async (...args: unknown[]) => {
      requests.push(args)
      return { ok: true, data: null }
    },
    send() {},
  })
  runInNewContext(code, {
    exports: {},
    __SDK_ACCOUNTS__: true,
    process: { platform, argv: messaging ? ["--sdk-primary", "--sdk-compose-enabled"] : [] },
    require(name: string) {
      if (name === "electron")
        return {
          ipcRenderer: ipc,
          contextBridge: {
            exposeInMainWorld: (key: string, value: unknown) => {
              exposed[key] = value
            },
          },
          webUtils: {},
        }
      if (name === "./subscription-multiplexer") return { createSubscriptionMultiplexer }
      if (name.startsWith("../shared/"))
        return require(fileURLToPath(new URL(`../src/${name.slice(3)}.ts`, import.meta.url)))
      throw Error(name)
    },
  })
  return { desktop: exposed.desktop, ipc, requests }
}

for (const platform of ["darwin", "win32", "linux"])
  test(`${platform} SDK workspace carries integration requests and call events through preload`, async () => {
    const { desktop, ipc, requests } = preload(platform)
    const read = { targetId: "account", deviceId: "modules", path: "/rtc/modules", method: "GET" }
    const call = {
      targetId: "account",
      deviceId: "private-call",
      path: "/rtc/call/begin",
      method: "POST",
      body: { conversationId: "conversation" },
    }
    await desktop.accountData.rtc(read)
    await desktop.accountData.rtc(call)
    await desktop.openMeeting({ targetId: "account", path: "/" })
    await desktop.meetingPreferences({ targetId: "account" })
    assert.deepEqual(
      requests.map(([channel]) => channel),
      [
        ACCOUNT_DATA_CHANNELS.rtc,
        ACCOUNT_DATA_CHANNELS.rtc,
        DESKTOP_CHANNELS.openMeeting,
        DESKTOP_CHANNELS.meetingPreferences,
      ],
    )
    assert.equal(requests[0][1], read)
    assert.equal(requests[1][1], call)
    const events: unknown[] = []
    const stop = desktop.accountData.onCallMedia((value: unknown) => events.push(value))
    const effect = { targetId: "account", callLease: "renderer", id: "effect", op: "permissions" }
    ipc.emit(ACCOUNT_DATA_CHANNELS.callMedia, {}, effect)
    stop()
    ipc.emit(ACCOUNT_DATA_CHANNELS.callMedia, {}, effect)
    assert.deepEqual(events, [effect])
  })

test("read-only SDK preview does not expose meeting or media commands", () => {
  const { desktop } = preload("darwin", false)
  assert.equal(desktop.accountData.rtc, undefined)
  assert.equal(desktop.accountData.onCallMedia, undefined)
  assert.equal(desktop.openMeeting, undefined)
})
