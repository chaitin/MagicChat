import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"
import { randomUUID } from "node:crypto"

const code = ts.transpileModule(
  await readFile(new URL("../src/main/meeting-settings-view.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText

function fixture() {
  const views: any[] = [],
    requests: any[] = [],
    identities: any[] = []
  const launch = { enabled: true, url: "https://meet.test", identity_origin: "https://chat.test" }
  let launchReads = 0
  let legacy = false,
    expired = false
  let presenceStatus = 200
  let loadGate: Promise<void> | undefined
  const tabStorage = new Map<string, string>([["magicmeet:tab-device", "tab-id"]])
  const ringStorage = new Map<string, string>([["magicmeet:ring-device", "ring-id"]])
  let preferences = { receive_calls: "members", do_not_disturb: false, device_ring_enabled: true }
  const exports: any = {}
  class View {
    webContents: any
    options: any
    constructor(options: any) {
      this.options = options
      views.push(this)
      const viewId = views.length
      const contents = new EventEmitter()
      let destroyed = false,
        current = ""
      this.webContents = Object.assign(contents, {
        id: viewId,
        isDestroyed: () => destroyed,
        getURL: () => current,
        setWindowOpenHandler() {},
        async loadURL(url: string) {
          if (loadGate) await loadGate
          await Promise.resolve()
          current = legacy ? url : new URL(new URL(url).searchParams.get("return_to")!, url).href
          contents.emit("did-finish-load")
        },
        close() {
          destroyed = true
          contents.emit("destroyed")
        },
        executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) =>
          runInNewContext(scripts[0].code, {
            location: { origin: new URL(current).origin },
            sessionStorage: {
              getItem: (key: string) => tabStorage.get(key),
              setItem: (key: string, value: string) => tabStorage.set(key, value),
            },
            localStorage: {
              getItem: (key: string) => ringStorage.get(key),
              setItem: (key: string, value: string) => ringStorage.set(key, value),
            },
            AbortSignal,
            fetch: async (path: string, input: any) => {
              requests.push({
                path,
                origin: new URL(current).origin,
                viewId,
                ...input,
              })
              if (path === "/api/v1/me")
                return {
                  ok: true,
                  json: async () => ({
                    user: expired ? null : { id: "alice" },
                    csrf_token: "private-csrf",
                  }),
                }
              if (path.startsWith("/api/v1/meetings/active"))
                return {
                  ok: presenceStatus === 200,
                  status: presenceStatus,
                  json: async () => ({ sessions: [{ id: "ongoing" }], next_offset: 1 }),
                }
              if (input.method === "PATCH")
                preferences = { ...preferences, ...JSON.parse(input.body) }
              return {
                ok: true,
                json: async () => ({ ...preferences, secret: "must-not-cross-ipc" }),
              }
            },
          }),
      })
    }
  }
  runInNewContext(code, {
    exports,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    require(name: string) {
      if (name === "node:crypto") return { randomUUID }
      if (name === "electron") return { WebContentsView: View }
      if (name === "./document-identity")
        return {
          documentIdentity: (_contents: unknown, options: unknown) => {
            identities.push(options)
            return { consume: () => false, close() {} }
          },
        }
      if (name === "./meeting-browser-session")
        return {
          acquireMeetingBrowser: () => ({ session: {}, onHeaders: () => () => {}, release() {} }),
        }
      throw new Error(name)
    },
  })
  const manager = new exports.MeetingSettingsView()
  const credentials = {
    targetId: "alice",
    assertCurrent: async () => {},
    launch: async () => {
      launchReads++
      return { ...launch }
    },
    bootstrap: async () => ({ code: "one-use" }),
  }
  return {
    manager,
    credentials,
    views,
    requests,
    launch,
    identities,
    tabStorage,
    ringStorage,
    pauseLoads() {
      let resume!: () => void
      loadGate = new Promise<void>((resolve) => {
        resume = resolve
      })
      return () => {
        loadGate = undefined
        resume()
      }
    },
    get launchReads() {
      return launchReads
    },
    legacy: (value: boolean) => {
      legacy = value
    },
    expired: (value: boolean) => {
      expired = value
    },
    presenceStatus: (value: number) => {
      presenceStatus = value
    },
  }
}

test("desktop presence reuses the authenticated read-only browser and cannot issue a meeting mutation", async () => {
  const f = fixture()
  try {
    const page = await f.manager.activeMeetings(f.credentials, 100)
    assert.equal(page.sessions[0].id, "ongoing")
    assert.equal(f.requests.at(-1).path, "/api/v1/meetings/active?offset=100")
    assert.equal(f.requests.at(-1).headers["X-RTC-Device-ID"], "tab-id")
    assert.equal(f.requests.at(-1).body, undefined)
    assert.equal(f.requests.at(-1).credentials, "same-origin")
    assert.equal(f.requests.at(-1).redirect, "error")
    assert.equal(f.views[0].options.webPreferences.backgroundThrottling, false)
    await assert.rejects(() => f.manager.activeMeetings(f.credentials, -1), /分页/)
    await assert.rejects(() => f.manager.activeMeetings(f.credentials, Infinity), /分页/)
  } finally {
    f.manager.close()
  }
})

test("a hung presence renderer times out and the next read creates a fresh browser", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = fixture()
  try {
    await f.manager.activeMeetings(f.credentials, 0)
    f.views[0].webContents.executeJavaScriptInIsolatedWorld = () => new Promise(() => {})
    const pending = f.manager.activeMeetings(f.credentials, 0)
    const rejected = assert.rejects(pending, /超时/)
    await new Promise<void>((resolve) => setImmediate(resolve))
    t.mock.timers.tick(15000)
    await rejected
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    await f.manager.activeMeetings(f.credentials, 0)
    assert.equal(f.views.length, 2)
  } finally {
    f.manager.close()
    t.mock.timers.reset()
  }
})

for (const status of [401, 403]) {
  test(`presence reauthorizes after an expired login (${status}) on the next poll`, async () => {
    const f = fixture()
    try {
      await f.manager.activeMeetings(f.credentials, 0)
      f.presenceStatus(status)
      await assert.rejects(f.manager.activeMeetings(f.credentials, 0), /无法读取/)
      assert.equal(f.views[0].webContents.isDestroyed(), true)
      f.presenceStatus(200)
      const page = await f.manager.activeMeetings(f.credentials, 0)
      assert.equal(page.sessions[0].id, "ongoing")
      assert.equal(f.views.length, 2)
      assert.equal(f.requests.at(-1).viewId, 2)
      await f.manager.activeMeetings(f.credentials, 1)
      assert.equal(f.views.length, 2, "successful polls reuse the reauthorized browser")
    } finally {
      f.manager.close()
    }
  })
}

test("a failed old presence read cannot discard a newer account browser", async () => {
  const f = fixture()
  try {
    await f.manager.activeMeetings(f.credentials, 0)
    let reject!: (error: Error) => void
    f.views[0].webContents.executeJavaScriptInIsolatedWorld = () =>
      new Promise((_resolve, fail) => {
        reject = fail
      })
    const pending = f.manager.activeMeetings(f.credentials, 0)
    const rejected = assert.rejects(pending, /expired/)
    await new Promise<void>((resolve) => setImmediate(resolve))
    await f.manager.activeMeetings({ ...f.credentials, targetId: "bob" }, 0)
    reject(new Error("expired"))
    await rejected
    assert.equal(f.views[1].webContents.isDestroyed(), false)
    await f.manager.activeMeetings({ ...f.credentials, targetId: "bob" }, 0)
    assert.equal(f.views.length, 2)
  } finally {
    f.manager.close()
  }
})

test("inline preferences use an isolated view and return only public settings with device binding", async () => {
  const f = fixture()
  try {
    const value = await f.manager.preferences(f.credentials)
    assert.deepEqual(JSON.parse(JSON.stringify(value)), {
      receive_calls: "members",
      do_not_disturb: false,
      device_ring_enabled: true,
    })
    const changed = await f.manager.preferences(f.credentials, { device_ring_enabled: false })
    assert.equal(changed.device_ring_enabled, false)
    assert.equal(f.views.length, 1)
    assert.equal(f.launchReads, 2)
    assert.equal(f.views[0].options.webPreferences.nodeIntegration, false)
    const request = f.requests.at(-1)
    assert.equal(request.path, "/api/v1/preferences")
    assert.equal(request.headers["X-CSRF-Token"], "private-csrf")
    assert.equal(request.headers["X-RTC-Ring-Device-ID"], "ring-id")
    assert.equal(request.headers["X-RTC-Device-ID"], "tab-id")
    assert.equal(request.redirect, "error")
  } finally {
    f.manager.close()
  }
})

test("HTTP meeting services support reading and saving settings with an HTTPS identity provider", async () => {
  const f = fixture()
  try {
    f.launch.url = "http://10.10.4.141:18085"
    await f.manager.preferences(f.credentials)
    const saved = await f.manager.preferences(f.credentials, { do_not_disturb: true })
    assert.equal(saved.do_not_disturb, true)
    assert.equal(f.views.length, 1)
    assert.ok(f.requests.every((request) => request.origin === f.launch.url))
    assert.equal(f.identities[0].issuer, "https://chat.test")
  } finally {
    f.manager.close()
  }
})

test("HTTP preference writes initialize stable device identifiers without page-side crypto", async () => {
  const f = fixture()
  try {
    f.launch.url = "http://10.10.4.141:18085"
    f.tabStorage.clear()
    f.ringStorage.clear()
    await f.manager.preferences(f.credentials)
    const first = f.requests.at(-1).headers
    await f.manager.preferences(f.credentials, { device_ring_enabled: false })
    const saved = f.requests.at(-1).headers
    assert.match(first["X-RTC-Device-ID"], /^[a-f0-9-]{36}$/)
    assert.match(first["X-RTC-Ring-Device-ID"], /^[a-f0-9-]{36}$/)
    assert.equal(first["X-RTC-Device-ID"], saved["X-RTC-Device-ID"])
    assert.equal(first["X-RTC-Ring-Device-ID"], saved["X-RTC-Ring-Device-ID"])
    assert.equal(f.ringStorage.get("magicmeet:ring-device"), saved["X-RTC-Ring-Device-ID"])
  } finally {
    f.manager.close()
  }
})

test("concurrent initial preference reads share one view", async () => {
  const f = fixture()
  try {
    const values = await Promise.all([
      f.manager.preferences(f.credentials),
      f.manager.preferences(f.credentials),
    ])
    assert.equal(values.length, 2)
    assert.ok(values.every((value) => value.receive_calls === "members"))
    assert.equal(f.views.length, 1)
    assert.equal(f.identities.length, 1)
  } finally {
    f.manager.close()
  }
})

test("readers arriving during browser login share initialization and both finish", async () => {
  const f = fixture()
  const resume = f.pauseLoads()
  try {
    const first = f.manager.preferences(f.credentials)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const second = f.manager.preferences(f.credentials)
    const result = Promise.all([first, second])
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(f.views.length, 1)
    assert.equal(f.requests.length, 0)
    resume()
    await result
    assert.equal(f.views.length, 1)
  } finally {
    resume()
    f.manager.close()
  }
})

test("explicit closure cancels all readers sharing a pending login", async () => {
  const f = fixture()
  const resume = f.pauseLoads()
  try {
    const pending = Promise.allSettled([
      f.manager.preferences(f.credentials),
      f.manager.preferences(f.credentials),
    ])
    await new Promise<void>((resolve) => setImmediate(resolve))
    f.manager.close()
    const results = await pending
    assert.ok(results.every((result) => result.status === "rejected"))
    assert.equal(f.views.length, 1)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    assert.equal(f.requests.length, 0)
  } finally {
    resume()
    f.manager.close()
  }
})

test("concurrent initialization failures reach every reader and allow a fresh retry", async () => {
  const f = fixture()
  try {
    f.legacy(true)
    const results = await Promise.allSettled([
      f.manager.preferences(f.credentials),
      f.manager.preferences(f.credentials),
    ])
    assert.ok(results.every((result) => result.status === "rejected"))
    assert.equal(f.views.length, 1)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    f.legacy(false)
    await f.manager.preferences(f.credentials)
    assert.equal(f.views.length, 2)
  } finally {
    f.manager.close()
  }
})

test("concurrent readers still share a view when configuration reads finish in reverse order", async () => {
  const f = fixture()
  try {
    let resolve!: (value: typeof f.launch) => void
    const first = f.manager.preferences({
      ...f.credentials,
      launch: () =>
        new Promise<typeof f.launch>((done) => {
          resolve = done
        }),
    })
    const second = f.manager.preferences(f.credentials)
    await second
    resolve({ ...f.launch })
    await first
    assert.equal(f.views.length, 1)
    assert.equal(f.identities.length, 1)
  } finally {
    f.manager.close()
  }
})

for (const staleConfiguration of [
  { enabled: true, url: "https://old-meet.test", identity_origin: "https://chat.test" },
  { enabled: false, url: "", identity_origin: "https://chat.test" },
]) {
  test(`a slow stale configuration cannot replace or close a newer settings view (enabled=${staleConfiguration.enabled})`, async () => {
    const f = fixture()
    try {
      let resolve!: (value: typeof f.launch) => void
      const stale = f.manager.preferences({
        ...f.credentials,
        launch: () =>
          new Promise<typeof f.launch>((done) => {
            resolve = done
          }),
      })
      const rejected = assert.rejects(stale)
      await f.manager.preferences(f.credentials)
      const previousRequests = f.requests.length
      resolve(staleConfiguration)
      await rejected
      assert.equal(f.views.length, 1)
      assert.equal(f.views[0].webContents.isDestroyed(), false)
      assert.equal(f.requests.length, previousRequests)
    } finally {
      f.manager.close()
    }
  })
}

test("an older service serving HTML at auth/launch fails immediately and retry creates a fresh view", async () => {
  const f = fixture()
  try {
    f.legacy(true)
    await assert.rejects(f.manager.preferences(f.credentials), /版本不支持内嵌设置/)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    f.legacy(false)
    await f.manager.preferences(f.credentials)
    assert.equal(f.views.length, 2)
  } finally {
    f.manager.close()
  }
})

test("expired preference sessions discard their view so a retry can authorize again", async () => {
  const f = fixture()
  try {
    f.expired(true)
    await assert.rejects(f.manager.preferences(f.credentials), /登录已失效/)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    f.expired(false)
    await f.manager.preferences(f.credentials)
    assert.equal(f.views.length, 2)
  } finally {
    f.manager.close()
  }
})

test("invalid preference changes are rejected before creating a browser view", async () => {
  const f = fixture()
  await assert.rejects(f.manager.preferences(f.credentials, { unexpected: true }), /设置无效/)
  assert.equal(f.views.length, 0)
})

for (const change of [undefined, { do_not_disturb: true }]) {
  test(`changing the meeting service replaces the cached view before ${change ? "saving" : "reading"} preferences`, async () => {
    const f = fixture()
    try {
      await f.manager.preferences(f.credentials)
      const previousRequests = f.requests.length
      f.launch.url = "https://new-meet.test"
      await f.manager.preferences(f.credentials, change)
      assert.equal(f.views.length, 2)
      assert.equal(f.views[0].webContents.isDestroyed(), true)
      assert.equal(f.views[1].webContents.isDestroyed(), false)
      assert.ok(
        f.requests
          .slice(previousRequests)
          .every((request) => request.origin === f.launch.url && request.viewId === 2),
      )
      assert.equal(f.requests.at(-1).method, change ? "PATCH" : "GET")
    } finally {
      f.manager.close()
    }
  })
}

test("changing only the identity provider reauthorizes the preferences view", async () => {
  const f = fixture()
  try {
    await f.manager.preferences(f.credentials)
    f.launch.identity_origin = "https://new-chat.test"
    await f.manager.preferences(f.credentials, { receive_calls: "friends" })
    assert.equal(f.views.length, 2)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    assert.equal(f.identities[1].issuer, "https://new-chat.test")
    assert.equal(f.requests.at(-1).viewId, 2)
  } finally {
    f.manager.close()
  }
})

test("equivalent endpoint origins reuse the current settings view", async () => {
  const f = fixture()
  try {
    await f.manager.preferences(f.credentials)
    f.launch.url = "https://MEET.TEST:443/"
    f.launch.identity_origin = "https://CHAT.TEST:443/"
    await f.manager.preferences(f.credentials)
    assert.equal(f.launchReads, 2)
    assert.equal(f.views.length, 1)
    assert.equal(f.views[0].webContents.isDestroyed(), false)
  } finally {
    f.manager.close()
  }
})

test("closing settings during configuration refresh cannot recreate a stale view", async () => {
  const f = fixture()
  try {
    await f.manager.preferences(f.credentials)
    const previousRequests = f.requests.length
    let resolve!: (value: typeof f.launch) => void
    const refreshing = f.manager.preferences({
      ...f.credentials,
      launch: () =>
        new Promise<typeof f.launch>((done) => {
          resolve = done
        }),
    })
    f.manager.close()
    resolve({ ...f.launch })
    await assert.rejects(refreshing, /会议设置已关闭/)
    assert.equal(f.views.length, 1)
    assert.equal(f.views[0].webContents.isDestroyed(), true)
    assert.equal(f.requests.length, previousRequests)
  } finally {
    f.manager.close()
  }
})

for (const configuration of [
  { enabled: false },
  { url: "" },
  { url: "https://meet.test/path" },
  { identity_origin: "http://chat.test" },
]) {
  test(`disabled or invalid configuration discards the cache without reading or writing: ${JSON.stringify(configuration)}`, async () => {
    const f = fixture()
    try {
      await f.manager.preferences(f.credentials)
      const previousRequests = f.requests.length
      Object.assign(f.launch, configuration)
      await assert.rejects(
        f.manager.preferences(f.credentials, { do_not_disturb: true }),
        /会议服务尚未配置|会议服务地址无效/,
      )
      assert.equal(f.views[0].webContents.isDestroyed(), true)
      assert.equal(f.requests.length, previousRequests)
      assert.equal(f.views.length, 1)
      Object.assign(f.launch, {
        enabled: true,
        url: "https://meet.test",
        identity_origin: "https://chat.test",
      })
      await f.manager.preferences(f.credentials)
      assert.equal(f.views.length, 2)
    } finally {
      f.manager.close()
    }
  })
}
