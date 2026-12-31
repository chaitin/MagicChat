import { integrationErrorMessage } from "../../shared/integration-error.ts"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { meetingPageURL } from "../../shared/meeting-page.ts"
import { createRTCDisplayMediaHandler } from "../src/main/rtc-display-capture.ts"

const code = ts.transpileModule(
  await readFile(new URL("../src/main/meeting-window.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText
const browserCode = ts.transpileModule(
  await readFile(new URL("../src/main/meeting-browser-session.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText

function harness(interruptInitial = false, platform = "linux", env: Record<string, string> = {}) {
  const windows: any[] = []
  const network: any[] = []
  const dialogs: any[] = []
  const captureSources: any[] = []
  const partitions: string[] = []
  let clearedSessions = 0
  let navigationPlan = async (_url: string) => {}
  let nativePlan: (executable: string, signal: AbortSignal) => Promise<any> = async () => undefined
  const captureIPC = new Map<string, (event: any, mode: unknown) => void>()
  const closeTimers = new Map<number, () => void>()
  let nextTimer = 0
  let closeChoice = 1
  let handlers: any = {}
  const isolated: any = {
    webRequest: {
      onBeforeSendHeaders: (value: any) => {
        handlers.headers = value
      },
    },
    setPermissionRequestHandler: (value: any) => {
      handlers.permission = value
    },
    setPermissionCheckHandler: (value: any) => {
      handlers.check = value
    },
    setDisplayMediaRequestHandler: (value: any, options: any) => {
      handlers.display = value
      handlers.displayOptions = options
    },
    clearStorageData: async () => {
      clearedSessions++
    },
  }
  class FakeWindow extends EventEmitter {
    destroyed = false
    crashed = false
    visible = false
    files: string[] = []
    pickerIPC = new Map<string, (event: any, index?: unknown) => any>()
    hangActivity = false
    options: any
    urls: any[] = []
    loadingPages: string[] = []
    contents = new EventEmitter()
    active: boolean | undefined = false
    mode: string | undefined
    invitationHeight: number | undefined
    cleanup?: () => Promise<void> = async () => {}
    cleanupCalls = 0
    legacyCloseCalls = 0
    sizes: number[][] = []
    account: string | null = "meeting-alice"
    webContents: any
    constructor(options: any) {
      super()
      this.options = options
      windows.push(this)
      this.webContents = Object.assign(this.contents, {
        id: 1,
        isDestroyed: () => this.destroyed,
        isCrashed: () => this.crashed,
        insertCSS: async (_css: string) => "host-window-controls",
        mainFrame: {},
        getURL: () => this.urls.at(-1)?.url ?? "",
        executeJavaScript: async (code: string) => {
          if (code.includes("__magicMeetClose")) {
            if (!this.cleanup) return false
            this.cleanupCalls++
            await this.cleanup()
            return true
          }
          if (this.hangActivity) return new Promise(() => {})
          return code.includes("__magicMeetMediaMode")
            ? { active: this.active, mode: this.mode, invitationHeight: this.invitationHeight }
            : this.active
        },
        executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) =>
          scripts[0].code.includes("/api/v1/me")
            ? { account: this.account, active: this.active !== false }
            : null,
        ipc: {
          handle: (channel: string, handler: any) => this.pickerIPC.set(channel, handler),
        },
        setWindowOpenHandler: (value: any) => {
          handlers.popup = value
        },
        close: ({ waitForBeforeUnload }: { waitForBeforeUnload: boolean }) => {
          this.legacyCloseCalls++
          if (waitForBeforeUnload && this.active) {
            let allowed = false
            this.contents.emit("will-prevent-unload", { preventDefault: () => (allowed = true) })
            if (!allowed) return
          }
          this.destroy()
        },
      })
    }
    async loadFile(path: string) {
      this.files.push(path)
    }
    async loadURL(url: string, options: any = {}) {
      if (url.startsWith("data:text/html")) {
        this.loadingPages.push(url)
        return
      }
      this.urls.push({ url, options })
      await navigationPlan(url)
      if (interruptInitial && this.urls.length === 1) {
        this.webContents.emit(
          "will-redirect",
          { preventDefault() {} },
          "https://chat.test/oidc/authorize?redirect_uri=https%3A%2F%2Fmeet.test%2Fauth%2Fcallback",
        )
        throw Object.assign(new Error("superseded navigation"), { code: "ERR_FAILED" })
      }
      if (url.endsWith("/oidc/native-session")) {
        handlers.headers(
          {
            url,
            method: "POST",
            webContentsId: 1,
            resourceType: "mainFrame",
            requestHeaders: { Origin: "https://meet.test", "Sec-Fetch-Site": "cross-site" },
          },
          (value: any) => {
            handlers.bootstrapHeaders = value.requestHeaders
          },
        )
        await new Promise<void>((resolve) => {
          handlers.completeBootstrap = resolve
        })
      }
    }
    setSize(width: number, height: number) {
      this.sizes.push([width, height])
    }
    center() {}
    isMaximized() {
      return false
    }
    isFullScreen() {
      return false
    }
    getBounds() {
      return { x: 0, y: 0, width: 440, height: 360 }
    }
    show() {
      this.visible = true
    }
    focus() {}
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
      this.emit("closed")
    }
  }
  const exports: any = {}
  let browserModule: any
  const requireModule = (name: string): any => {
    if (name === "./meeting-browser-session") {
      if (!browserModule) {
        browserModule = {}
        runInNewContext(browserCode, { exports: browserModule, require: requireModule })
      }
      return browserModule
    }
    if (name.endsWith("/integration-error")) return { integrationErrorMessage }
    if (name === "node:crypto") return { randomUUID: () => "random-window" }
    if (name === "electron")
      return {
        session: {
          fromPartition: (partition: string) => {
            partitions.push(partition)
            return isolated
          },
        },
      }
    throw new Error(name)
  }
  let layoutTick: (() => void) | undefined
  runInNewContext(code, {
    exports,
    __dirname: "/app/main",
    URL,
    URLSearchParams,
    Error,
    Buffer,
    AbortSignal,
    AbortController,
    setTimeout(fn: () => void) {
      const id = ++nextTimer
      closeTimers.set(id, fn)
      return id
    },
    clearTimeout(id: number) {
      closeTimers.delete(id)
    },
    setInterval(fn: () => void, delay: number) {
      if (delay === 750) layoutTick = fn
      return setInterval(fn, delay)
    },
    clearInterval,
    process: { platform, env },
    require(name: string) {
      if (name === "node:path") return { join: (...paths: string[]) => paths.join("/") }
      if (name === "node:os") return { release: () => "25.0.0" }
      if (name === "./rtc-native-screen-picker")
        return {
          selectNativeScreenSource: (executable: string, signal: AbortSignal) =>
            nativePlan(executable, signal),
        }
      if (name === "./rtc-windows-screen-picker")
        return { selectWindowsScreenSource: (signal: AbortSignal) => nativePlan("windows", signal) }
      if (name.endsWith("/integration-error")) return { integrationErrorMessage }
      if (name === "node:crypto") return { randomUUID: () => "random-window" }
      if (name.endsWith("/meeting-page")) return { meetingPageURL }
      if (name === "./rtc-display-capture")
        return {
          createRTCDisplayMediaHandler,
          orderDisplaySources: (sources: any[]) =>
            [...sources].sort(
              (a, b) => Number(b.id.startsWith("screen:")) - Number(a.id.startsWith("screen:")),
            ),
        }
      if (name === "./rtc-linux-screen-picker")
        return {
          supportsX11ScreenPicker: () => env.XDG_SESSION_TYPE === "x11" && !env.WAYLAND_DISPLAY,
          selectX11ScreenSource: (signal: AbortSignal) => nativePlan("x11", signal),
        }
      if (name === "electron")
        return {
          BrowserWindow: FakeWindow,
          nativeTheme: { shouldUseDarkColors: true },
          ipcMain: {
            handle: (channel: string, handler: any) => captureIPC.set(channel, handler),
            removeHandler: (channel: string) => captureIPC.delete(channel),
          },
          screen: {
            getDisplayMatching: () => ({
              workAreaSize: { width: 1280, height: 800 },
              workArea: { x: -1280, y: 0, width: 1280, height: 800 },
            }),
          },
          session: {
            fromPartition: (partition: string) => {
              partitions.push(partition)
              return isolated
            },
          },
          net: {
            fetch: async (url: string, init: any) => {
              network.push({ url, init })
              return { ok: true, json: async () => ({ code: "one-use-bootstrap" }) }
            },
          },
          desktopCapturer: { getSources: async () => captureSources },
          dialog: {
            showMessageBox: async (_window: any, options: any) => {
              dialogs.push(options)
              return { response: closeChoice }
            },
            showMessageBoxSync: () => 0,
          },
        }
      return requireModule(name)
    },
  })
  const credentials = {
    targetId: "account",
    serverUrl: "https://chat.test",
    userId: "alice",
    assertCurrent: async () => {},
    openMeeting: async (path = "/", params?: Record<string, string>) => ({
      url: meetingPageURL("https://meet.test", path, params),
    }),
    bootstrap: async (authorize: string, transaction: string) => {
      network.push({
        url: credentials.serverUrl + "/api/client/auth/oidc-bootstrap",
        init: { body: JSON.stringify({ authorize_url: authorize, view_transaction: transaction }) },
      })
      return { code: "one-use-bootstrap" }
    },
    launch: async () => ({
      url: "https://meet.test",
      enabled: true,
      identity_origin: "https://chat.test",
    }),
  }
  return {
    manager: new exports.MeetingWindow(),
    createManager: (getTheme: () => Promise<string>) => new exports.MeetingWindow(getTheme),
    windows,
    network,
    dialogs,
    captureSources,
    partitions,
    get clearedSessions() {
      return clearedSessions
    },
    setNavigationPlan: (plan: typeof navigationPlan) => {
      navigationPlan = plan
    },
    setNativePlan: (plan: typeof nativePlan) => {
      nativePlan = plan
    },
    captureIPC,
    closeTimers,
    credentials,
    setCloseChoice: (choice: number) => {
      closeChoice = choice
    },
    layout: async () => {
      layoutTick?.()
      await new Promise<void>((resolve) => setImmediate(resolve))
    },
    get handlers() {
      return handlers
    },
  }
}
test("theme warmup starts after the host finishes constructing its dependencies", async () => {
  const h = harness()
  let initialized = false
  let reads = 0
  const manager = h.createManager(async () => {
    assert.equal(initialized, true)
    reads++
    return "dark"
  })
  initialized = true
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(reads, 1)
  manager.closeAll()
})
test("meeting capture supports switching between native desktop selection and previews", async () => {
  const h = harness(false, "darwin")
  try {
    await h.manager.open(h.credentials)
    const contents = h.windows[0].webContents
    const configure = [...h.captureIPC.values()][0]
    const sender = { sender: contents, senderFrame: contents.mainFrame }
    assert.ok(
      h.windows[0].options.webPreferences.additionalArguments.includes(
        "--magicmeet-native-picker=true",
      ),
    )
    assert.equal(h.handlers.displayOptions.useSystemPicker, false)
    configure(sender, "preview")
    assert.equal(h.handlers.displayOptions.useSystemPicker, false)
    configure(sender, "native")
    assert.equal(h.handlers.displayOptions.useSystemPicker, false)
    assert.throws(() => configure({ ...sender, senderFrame: {} }, "preview"), /无效/)
    assert.throws(() => configure({ ...sender, sender: {} }, "preview"), /无效/)
    assert.throws(() => configure(sender, "bad-mode"), /无效/)
  } finally {
    h.manager.closeAll()
    assert.equal(h.captureIPC.size, 0)
  }
})

test("unsupported platforms offer preview capture without advertising native selection", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    assert.equal(h.handlers.displayOptions.useSystemPicker, false)
    assert.ok(
      window.options.webPreferences.additionalArguments.includes("--magicmeet-native-picker=false"),
    )
    assert.throws(
      () =>
        [...h.captureIPC.values()][0](
          { sender: window.webContents, senderFrame: window.webContents.mainFrame },
          "native",
        ),
      /不支持/,
    )
  } finally {
    h.manager.closeAll()
  }
})

function requestCapture(h: ReturnType<typeof harness>) {
  const results: any[] = []
  const { webContents } = h.windows[0]
  const pending = h.handlers.display({ frame: webContents.mainFrame }, (value: any) =>
    results.push(value),
  )
  return { pending, results }
}

function chooseSource(picker: any, id: string) {
  assert.ok(picker?.visible, "preview should request explicit source selection")
  picker.contents.emit(
    "will-navigate",
    { preventDefault() {} },
    `magicmeet-picker://select?id=${encodeURIComponent(id)}`,
  )
}

for (const platform of ["linux", "win32"]) {
  test(`an older meeting page can share a full display on ${platform}`, async () => {
    const h = harness(false, platform, { XDG_SESSION_TYPE: "x11" })
    try {
      await h.manager.open(h.credentials)
      const window = h.windows[0]
      assert.ok(
        window.options.webPreferences.additionalArguments.includes(
          "--magicmeet-native-picker=true",
        ),
      )
      const source = { id: "screen:1:0", name: "Main screen" }
      h.captureSources.push(source)
      const { pending, results } = requestCapture(h)
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(results, [])
      chooseSource(h.windows[1], source.id)
      await pending
      assert.deepEqual(results, [{ video: source }])
    } finally {
      h.manager.closeAll()
    }
  })
}

test("Linux only skips confirmation when Chromium marks the source as portal selected", async () => {
  for (const [env, id, delegated] of [
    [{ XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "wayland-0" }, "screen:1:0", false],
    [{ XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" }, "window:45:0", false],
    [{ XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" }, "window:45:0:s", true],
  ] as const) {
    const h = harness(false, "linux", env)
    try {
      await h.manager.open(h.credentials)
      const source = { id, name: "Shared source" }
      h.captureSources.push(source)
      const { pending, results } = requestCapture(h)
      await new Promise((resolve) => setImmediate(resolve))
      if (delegated) assert.equal(h.windows.length, 1)
      else {
        assert.deepEqual(results, [])
        chooseSource(h.windows[1], id)
      }
      await pending
      assert.deepEqual(results, [{ video: source }])
    } finally {
      h.manager.closeAll()
    }
  }
})

for (const scenario of ["cancel", "failure", "failure-without-previews", "missing-target"]) {
  test(`native picker ${scenario} takes the appropriate capture path`, async () => {
    const h = harness(false, "win32")
    try {
      await h.manager.open(h.credentials)
      const { webContents } = h.windows[0]
      const configure = [...h.captureIPC.values()][0]
      configure({ sender: webContents, senderFrame: webContents.mainFrame }, "native")
      const source = { id: "screen:1:0", name: "Main screen" }
      if (scenario !== "failure-without-previews") h.captureSources.push(source)
      h.setNativePlan(async () => {
        if (scenario === "cancel") return undefined
        if (scenario === "missing-target") return { kind: "window", id: 55 }
        throw new Error("无法打开窗口选择器，请使用预览卡片选择")
      })
      const { pending, results } = requestCapture(h)
      await new Promise((resolve) => setImmediate(resolve))
      if (scenario === "failure" || scenario === "missing-target") {
        assert.deepEqual(results, [])
        chooseSource(h.windows[1], source.id)
        await pending
        assert.deepEqual(results, [{ video: source }])
        assert.deepEqual(h.dialogs, [])
      } else {
        await pending
        assert.deepEqual(results, [{}])
        assert.equal(h.windows.length, 1)
        if (scenario === "cancel") assert.deepEqual(h.dialogs, [])
        else assert.match(h.dialogs[0].message, /无法打开窗口选择器/)
      }
    } finally {
      h.manager.closeAll()
    }
  })
}

test("meeting chooser opens a local page without encoding previews and limits access to its own frame", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const thumbnail = Buffer.alloc(160_000)
    const encoded: string[] = []
    const windowTitle = 'Chat <img src="unexpected">'
    h.captureSources.push(
      ...Array.from({ length: 18 }, (_, i) => {
        const id = i === 17 ? "screen:1" : `window:${i + 1}`
        return {
          id,
          name: i === 0 ? windowTitle : id,
          thumbnail: {
            toPNG: () => {
              encoded.push(id)
              return thumbnail
            },
          },
        }
      }),
    )
    const result: unknown[] = []
    const pending = h.handlers.display(
      { frame: h.windows[0].webContents.mainFrame, audioRequested: false },
      (value: unknown) => result.push(value),
    )
    await new Promise((resolve) => setImmediate(resolve))
    const picker = h.windows[1]
    assert.equal(picker.urls.length, 0)
    assert.match(picker.files[0], /meeting-preview[/]index\.html$/)
    assert.equal(picker.visible, true)
    const load = picker.pickerIPC.get("meeting-preview:load")!
    assert.equal(load({ senderFrame: h.windows[0].webContents.mainFrame }), undefined)
    const sender = { senderFrame: picker.webContents.mainFrame }
    const cards = load(sender)
    assert.equal(cards.length, 18)
    assert.equal(cards[0].id, "screen:1")
    assert.equal(cards[1].name, windowTitle)
    assert.equal(cards[1].thumbnail, undefined)
    assert.equal(encoded.length, 0)
    assert.equal(load(sender, 50), undefined)
    assert.equal(load(sender, 1), thumbnail)
    assert.deepEqual(encoded, ["window:1"])
    picker.contents.emit(
      "will-navigate",
      { preventDefault() {} },
      "magicmeet-picker://select?id=window%3A1",
    )
    await pending
    assert.deepEqual(result, [{ video: h.captureSources[0] }])
    assert.equal(picker.destroyed, true)
    assert.equal(load(sender, 2), undefined)
  } finally {
    h.manager.closeAll()
  }
})

for (const cancelBy of ["leave", "window-close", "renderer-crash"]) {
  test(`preview picker is dismissed on ${cancelBy} and late clicks cannot start sharing`, async () => {
    const h = harness()
    try {
      await h.manager.open(h.credentials)
      const window = h.windows[0]
      h.captureSources.push({
        id: "window:1",
        name: "Chat",
        thumbnail: { toDataURL: () => "data:image/png;base64,test" },
      })
      const results: any[] = []
      const pending = h.handlers.display({ frame: window.webContents.mainFrame }, (value: any) =>
        results.push(value),
      )
      await new Promise((resolve) => setImmediate(resolve))
      const picker = h.windows[1]
      if (cancelBy === "window-close") window.destroy()
      else if (cancelBy === "renderer-crash") window.contents.emit("render-process-gone")
      else
        [...h.captureIPC.values()][0](
          { sender: window.webContents, senderFrame: window.webContents.mainFrame },
          "cancel",
        )
      await pending
      assert.equal(picker.destroyed, true)
      assert.deepEqual(results, [{}])
      picker.contents.emit(
        "will-navigate",
        { preventDefault() {} },
        "magicmeet-picker://select?id=window%3A1",
      )
      assert.deepEqual(results, [{}])
    } finally {
      h.manager.closeAll()
    }
  })
}

test("leaving aborts native selection and ignores a late native source result", async () => {
  const h = harness(false, "darwin")
  try {
    await h.manager.open(h.credentials)
    let finish!: (value: any) => void
    let signal!: AbortSignal
    h.setNativePlan(async (_path, currentSignal) => {
      signal = currentSignal
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    const window = h.windows[0]
    const cancel = [...h.captureIPC.values()][0]
    cancel({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "native")
    const results: any[] = []
    const pending = h.handlers.display({ frame: window.webContents.mainFrame }, (value: any) =>
      results.push(value),
    )
    await new Promise((resolve) => setImmediate(resolve))
    cancel({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "cancel")
    assert.equal(signal.aborted, true)
    finish({ kind: "window", id: 1 })
    await pending
    assert.deepEqual(results, [{}])
    assert.equal(h.windows.length, 1)
  } finally {
    h.manager.closeAll()
  }
})

for (const timing of ["before-close", "during-close"]) {
  test(`a renderer crash ${timing} offers a working force-close path`, async () => {
    const h = harness()
    try {
      await h.manager.open(h.credentials)
      const window = h.windows[0]
      window.crashed = timing === "before-close"
      window.hangActivity = true
      window.emit("close", { preventDefault() {} })
      if (timing === "during-close") {
        window.crashed = true
        window.contents.emit("render-process-gone")
      }
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(h.dialogs.length, 1)
      assert.match(h.dialogs[0].message, /无响应/)
      assert.equal(window.destroyed, true)
      assert.equal(window.cleanupCalls, 0)
      assert.equal(h.closeTimers.size, 0)
      assert.equal(window.contents.listenerCount("render-process-gone"), 0)
    } finally {
      h.manager.closeAll()
    }
  })
}

for (const phase of ["activity-check", "leave"]) {
  test(`a hung ${phase} can cancel force-close and retry without getting stuck`, async () => {
    const h = harness()
    try {
      await h.manager.open(h.credentials)
      const window = h.windows[0]
      window.active = true
      window.hangActivity = phase === "activity-check"
      if (phase === "leave") window.cleanup = () => new Promise(() => {})
      window.emit("close", { preventDefault() {} })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(window.destroyed, false)
      assert.equal(h.closeTimers.size, 1)
      h.setCloseChoice(0)
      for (const timeout of h.closeTimers.values()) timeout()
      await new Promise((resolve) => setImmediate(resolve))
      assert.match(h.dialogs.at(-1).message, /无响应/)
      assert.equal(window.destroyed, false)
      assert.equal(h.closeTimers.size, 0)
      h.setCloseChoice(1)
      window.emit("close", { preventDefault() {} })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(h.closeTimers.size, 1)
      for (const timeout of h.closeTimers.values()) timeout()
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(window.destroyed, true)
      assert.equal(h.closeTimers.size, 0)
    } finally {
      h.manager.closeAll()
    }
  })
}

test("closing a meeting window waits for leave and coalesces repeated close clicks", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    window.active = true
    let release!: () => void
    window.cleanup = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    let prevented = 0
    const close = () =>
      window.emit("close", {
        preventDefault() {
          prevented++
        },
      })
    close()
    close()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(prevented, 2)
    assert.equal(window.cleanupCalls, 1)
    assert.equal(window.destroyed, false)
    release()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(window.destroyed, true)
  } finally {
    h.manager.closeAll()
  }
})

test("an active meeting on a legacy page closes through beforeunload after one confirmation", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    window.active = true
    window.cleanup = undefined
    window.emit("close", { preventDefault() {} })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.dialogs.length, 1)
    assert.equal(h.dialogs[0].type, "question")
    assert.equal(window.cleanupCalls, 0)
    assert.equal(window.legacyCloseCalls, 1)
    assert.equal(window.destroyed, true)
  } finally {
    h.manager.closeAll()
  }
})

test("fallback window controls work on meeting and identity pages but reject other frames and origins", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    const css: string[] = []
    window.webContents.insertCSS = async (value: string) => {
      css.push(value)
    }
    window.contents.emit("dom-ready")
    assert.match(css[0]!, /-webkit-app-region:drag/)
    assert.match(css[0]!, /magicchat-meeting-window-controls/)
    const control = [...h.captureIPC.entries()].find(([channel]) => channel.endsWith(":window"))![1]
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    let minimized = 0
    window.minimize = () => minimized++
    control(event, "minimize")
    assert.equal(minimized, 1)
    await window.loadURL("https://chat.test/oidc/authorize")
    control(event, "minimize")
    assert.equal(minimized, 2)
    assert.throws(() => control({ ...event, senderFrame: {} }, "minimize"), /无效/)
    assert.throws(() => control(event, "invalid"), /无效/)
    await window.loadURL("https://other.example/")
    assert.throws(() => control(event, "minimize"), /无效/)
  } finally {
    h.manager.closeAll()
  }
})

test("failed leave keeps the meeting window alive and permits a close retry", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    window.active = true
    window.cleanup = async () => {
      throw new Error("leave unavailable")
    }
    window.emit("close", { preventDefault() {} })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(window.destroyed, false)
    window.cleanup = async () => {}
    window.emit("close", { preventDefault() {} })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(window.destroyed, true)
  } finally {
    h.manager.closeAll()
  }
})
test("cancelling native close keeps the ongoing meeting and allows a later confirmation", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    window.active = true
    h.setCloseChoice(0)
    window.emit("close", { preventDefault() {} })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(window.destroyed, false)
    assert.equal(window.cleanupCalls, 0)
    h.setCloseChoice(1)
    window.emit("close", { preventDefault() {} })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(window.destroyed, true)
    assert.equal(window.cleanupCalls, 1)
  } finally {
    h.manager.closeAll()
  }
})
test("invitation content never resizes the window, while entering a meeting grows it once", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials, "/", { media_mode: "video" })
    const window = h.windows[0]
    for (const height of [650, 400, 1000, 350]) {
      window.invitationHeight = height
      await h.layout()
    }
    assert.equal(window.sizes.length, 0)
    window.active = true
    window.mode = "video"
    await h.layout()
    assert.deepEqual(window.sizes, [[960, 640]])
    await h.layout()
    assert.equal(window.sizes.length, 1)
  } finally {
    h.manager.closeAll()
  }
})

test("new meeting windows authorize automatically and preserve the original launch parameters", async () => {
  const h = harness()
  h.credentials.openMeeting = async () => {
    throw new Error("must not fetch the same launch configuration again")
  }
  await h.manager.open(h.credentials, "/", {
    media_mode: "audio",
    conversation_id: "11111111-1111-4111-8111-111111111111",
  })
  const url = new URL(h.windows[0].urls[0].url)
  assert.equal(url.origin, "https://meet.test")
  assert.equal(url.pathname, "/auth/launch")
  const destination = new URL(url.searchParams.get("return_to")!, url.origin)
  assert.equal(destination.searchParams.get("media_mode"), "audio")
  assert.equal(destination.searchParams.get("compact"), "1")
  assert.equal(h.windows[0].options.width, 560)
  assert.equal(h.windows[0].options.height, 580)
  assert.equal(
    destination.searchParams.get("conversation_id"),
    "11111111-1111-4111-8111-111111111111",
  )
  h.manager.closeAll()
})

test("ordinary window closes retain account login/cache; invalidation clears even after the window closed", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const first = h.windows[0]
    const session = first.options.webPreferences.session
    first.destroy()
    assert.equal(h.clearedSessions, 0)
    await h.manager.open(h.credentials)
    assert.equal(h.windows[1].options.webPreferences.session, session)
    assert.equal(h.partitions.length, 1)
    h.windows[1].destroy()
    h.manager.closeAll()
    assert.equal(h.clearedSessions, 1)
    await h.manager.open(h.credentials)
    assert.equal(h.partitions.length, 2)
  } finally {
    h.manager.closeAll()
  }
})

test("switching account releases retained meeting storage before opening another partition", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    h.windows[0].destroy()
    await h.manager.open({ ...h.credentials, targetId: "another-account" })
    assert.equal(h.clearedSessions, 1)
    assert.equal(h.partitions.length, 2)
  } finally {
    h.manager.closeAll()
  }
})

test("a slow remote navigation already has a visible local loading page in the host theme", async () => {
  const h = harness()
  let finish!: () => void
  const navigation = new Promise<void>((resolve) => {
    finish = resolve
  })
  h.setNavigationPlan(() => navigation)
  const opened = h.manager.open(h.credentials)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    const window = h.windows[0]
    assert.equal(window.visible, true)
    assert.match(decodeURIComponent(window.loadingPages[0]), /正在加载会议/)
    assert.equal(window.options.backgroundColor, "#1e1e1e")
    window.emit("ready-to-show")
    assert.equal(window.visible, true)
    finish()
    await opened
  } finally {
    finish()
    h.manager.closeAll()
  }
})

test("a verified warmup configuration can paint locally while the latest configuration is still loading", async () => {
  const h = harness()
  const configuration = await h.credentials.launch()
  h.manager.rememberConfiguration(h.credentials.targetId, configuration)
  let resolveConfiguration!: (value: typeof configuration) => void
  const gate = {
    promise: new Promise<typeof configuration>((resolve) => {
      resolveConfiguration = resolve
    }),
    resolve: (value: typeof configuration) => resolveConfiguration(value),
  }
  h.credentials.launch = () => gate.promise
  const opening = h.manager.open(h.credentials)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(h.windows[0].visible, true)
    assert.equal(h.windows[0].loadingPages.length, 1)
    assert.equal(h.windows[0].urls.length, 0, "a hint must never authorize remote navigation")
    gate.resolve(configuration)
    await opening
    assert.equal(new URL(h.windows[0].urls[0].url).origin, "https://meet.test")
  } finally {
    gate.resolve(configuration)
    h.manager.closeAll()
  }
})

test("a stale warmup configuration cannot navigate to the previous meeting service", async () => {
  const h = harness()
  const previous = await h.credentials.launch()
  h.manager.rememberConfiguration(h.credentials.targetId, previous)
  h.credentials.launch = async () => ({ ...previous, url: "https://new-meet.test" })
  try {
    await h.manager.open(h.credentials)
    assert.equal(h.windows[0].destroyed, true)
    assert.equal(h.windows[0].urls.length, 0)
    assert.equal(new URL(h.windows[1].urls[0].url).origin, "https://new-meet.test")
  } finally {
    h.manager.closeAll()
  }
})

test("cached launch paints before slow theme and account checks, but never navigates before account validation", async () => {
  const h = harness()
  h.manager.rememberConfiguration(h.credentials.targetId, await h.credentials.launch())
  h.manager.getTheme = () => new Promise(() => {})
  let release!: () => void
  const account = new Promise<void>((resolve) => {
    release = resolve
  })
  h.credentials.assertCurrent = () => account
  const opening = h.manager.open(h.credentials)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(h.windows[0].visible, true)
    assert.equal(h.windows[0].urls.length, 0)
    release()
    await opening
    assert.equal(h.windows[0].urls.length, 1)
  } finally {
    release()
    h.manager.closeAll()
  }
})

test("a stale account waiting for theme cannot replace a newer account's active meeting", async () => {
  const h = harness()
  let release!: (value: string) => void
  const theme = new Promise<string>(resolve => { release = resolve })
  let current = "alice"
  h.manager.getTheme = () => theme
  const first = h.manager.open({ ...h.credentials, assertCurrent: async () => {
    if (current !== "alice") throw new Error("account changed")
  } })
  const rejected = assert.rejects(first, /account changed/)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    current = "bob"
    h.manager.getTheme = async () => "light"
    await h.manager.open({ ...h.credentials, targetId: "bob" })
    const bob = h.windows[0]
    bob.active = true
    const partitions = h.partitions.length
    release("dark")
    await rejected
    assert.equal(bob.destroyed, false)
    assert.equal(h.windows.length, 1)
    assert.equal(h.partitions.length, partitions)
  } finally { release("light"); h.manager.closeAll() }
})

test("a delayed validation cannot restart a replaced window with a newer configuration", async () => {
  const h = harness()
  h.manager.rememberConfiguration(h.credentials.targetId, await h.credentials.launch())
  let release!: () => void
  const validation = new Promise<void>(resolve => { release = resolve })
  const opening = h.manager.open({ ...h.credentials,
    launch: async () => ({ ...(await h.credentials.launch()), url: "https://changed-meet.test" }),
    assertCurrent: () => validation,
  })
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.windows.length, 1)
    await h.manager.open({ ...h.credentials, targetId: "bob" })
    const bob = h.windows[1]
    bob.active = true
    release()
    await opening
    assert.equal(bob.destroyed, false)
    assert.equal(h.windows.length, 2, "the replaced launch must not restart itself")
  } finally { release(); h.manager.closeAll() }
})

test("an observed idle meeting login recovers on expiry, while active meetings and explicit logout stay put", async () => {
  const h = harness()
  await h.manager.open(h.credentials)
  const window = h.windows[0]
  await window.loadURL("https://meet.test/")
  window.webContents.emit("did-finish-load")
  await new Promise((resolve) => setImmediate(resolve))
  window.account = null
  window.active = true
  window.emit("focus")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(window.urls.at(-1).url, "https://meet.test/")
  window.active = false
  window.emit("focus")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(new URL(window.urls.at(-1).url).pathname, "/auth/launch")
  await window.loadURL("https://meet.test/")
  h.handlers.headers(
    { url: "https://meet.test/auth/logout", method: "POST", webContentsId: 1, requestHeaders: {} },
    () => {},
  )
  window.emit("focus")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(window.urls.at(-1).url, "https://meet.test/")
  h.manager.closeAll()
})

test("host account changes during authorization cannot resume a stale meeting login", async () => {
  const h = harness()
  let release!: () => void
  let current = true
  const credentials = {
    ...h.credentials,
    assertCurrent: async () => {
      if (!current) throw new Error("account changed")
    },
    bootstrap: async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { code: "old-account-code" }
    },
  }
  await h.manager.open(credentials)
  const window = h.windows[0]
  window.webContents.emit(
    "will-redirect",
    { preventDefault() {} },
    "https://chat.test/oidc/authorize?redirect_uri=https%3A%2F%2Fmeet.test%2Fauth%2Fcallback",
  )
  current = false
  release()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(
    window.urls.some((entry: { url: string }) => entry.url.endsWith("/oidc/native-session")),
    false,
  )
  h.manager.closeAll()
})

test("meeting window is isolated, keeps one live meeting and fences media permissions", async () => {
  const h = harness()
  await h.manager.open(h.credentials)
  const window = h.windows[0]
  assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.match(window.options.webPreferences.preload, /meetingCapture\.cjs$/)
  assert.equal(window.options.webPreferences.backgroundThrottling, false)
  window.active = true
  await h.manager.open(h.credentials, "/meetings/11111111-1111-4111-8111-111111111111")
  assert.equal(h.windows.length, 1)
  assert.equal(window.urls.length, 1)
  assert.equal(
    h.handlers.check(window.webContents, "media", "https://meet.test", { isMainFrame: true }),
    true,
  )
  assert.equal(
    h.handlers.check(window.webContents, "media", "https://meet.test", { isMainFrame: false }),
    false,
  )
  assert.equal(
    h.handlers.check(window.webContents, "geolocation", "https://meet.test", { isMainFrame: true }),
    false,
  )
  assert.deepEqual(h.handlers.popup({ url: "https://evil.test" }).action, "deny")
  h.manager.closeAll()
  assert.equal(window.destroyed, true)
})

test("late session permission and capture callbacks deny access after their meeting window closes", async () => {
  const h = harness()
  await h.manager.open(h.credentials)
  const window = h.windows[0]
  const contents = window.webContents
  const frame = contents.mainFrame
  const { check, permission, display, headers } = h.handlers
  h.manager.closeAll()
  Object.defineProperty(window, "webContents", {
    get() {
      throw new TypeError("Object has been destroyed")
    },
  })
  assert.equal(check(contents, "media", "https://meet.test", { isMainFrame: true }), false)
  assert.equal(check(null, "media", "https://meet.test", { isMainFrame: true }), false)
  let allowed: boolean | undefined
  permission(
    contents,
    "media",
    (value: boolean) => {
      allowed = value
    },
    { isMainFrame: true },
  )
  assert.equal(allowed, false)
  let capture: unknown
  await display({ frame, audioRequested: false }, (value: unknown) => {
    capture = value
  })
  assert.deepEqual(capture, {})
  let returned = false
  headers(
    { url: "https://meet.test/", method: "GET", webContentsId: contents.id, requestHeaders: {} },
    () => {
      returned = true
    },
  )
  assert.equal(returned, true)
  await h.layout()
})

test("idle settings and ended records can navigate in the existing window", async () => {
  const h = harness()
  await h.manager.open(h.credentials, "/", { settings: "1" })
  const window = h.windows[0]
  const first = "/meetings/11111111-1111-4111-8111-111111111111"
  const second = "/meetings/22222222-2222-4222-8222-222222222222"
  await h.manager.open(h.credentials, first)
  assert.equal(window.urls.at(-1).url, "https://meet.test" + first + "?compact=1")
  window.active = true
  await h.manager.open(h.credentials, second)
  assert.equal(window.urls.at(-1).url, "https://meet.test" + first + "?compact=1")
  window.active = false
  await h.manager.open(h.credentials, second)
  assert.equal(window.urls.at(-1).url, "https://meet.test" + second + "?compact=1")
  window.active = undefined
  await h.manager.open(h.credentials, "/")
  assert.equal(window.urls.at(-1).url, "https://meet.test" + second + "?compact=1")
  assert.equal(h.windows.length, 1)
  h.manager.closeAll()
})
test("only the configured issuer's exact RP authorization is bootstrapped, without sending host credentials to the meeting site", async () => {
  const h = harness()
  await h.manager.open(h.credentials)
  const window = h.windows[0]
  const navigate = (url: string) => {
    let denied = false
    window.webContents.emit(
      "will-redirect",
      {
        preventDefault() {
          denied = true
        },
      },
      url,
    )
    return denied
  }
  assert.equal(navigate("https://evil.test/oidc/authorize"), true)
  navigate(
    "https://chat.test/oidc/authorize?redirect_uri=https%3A%2F%2Fevil.test%2Fauth%2Fcallback",
  )
  assert.equal(h.network.length, 0)
  const authorize =
    "https://chat.test/oidc/authorize?redirect_uri=https%3A%2F%2Fmeet.test%2Fauth%2Fcallback"
  navigate(authorize)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(h.network.length, 1)
  assert.equal(h.network[0].url, "https://chat.test/api/client/auth/oidc-bootstrap")
  assert.equal(h.network[0].init.headers, undefined, "the window only calls the SDK bootstrap API")
  assert.equal(window.urls.at(-1).url, "https://chat.test/oidc/native-session")
  const body = window.urls.at(-1).options.postData[0].bytes.toString()
  assert.match(body, /code=one-use-bootstrap/)
  assert.equal(body.includes("host-token"), false)
  assert.equal(Object.keys(h.handlers.bootstrapHeaders).length, 0)
  assert.equal(navigate(authorize + "&state=other"), true)
  assert.equal(
    navigate(authorize),
    false,
    "the one-use issuer cookie must reach its bound authorize request",
  )
  assert.equal(navigate(authorize), true, "the authorize redirect cannot be replayed")
  h.handlers.completeBootstrap()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(h.manager.canQuit(), false, "quitting requires an explicit choice")
})

test("an intercepted initial authorization redirect does not destroy the replacement login window", async () => {
  const h = harness(true)
  await h.manager.open(h.credentials)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(h.windows[0].destroyed, false)
  assert.equal(h.windows[0].urls.at(-1).url, "https://chat.test/oidc/native-session")
  h.handlers.completeBootstrap()
  await new Promise((resolve) => setImmediate(resolve))
  h.manager.closeAll()
})

test("alternate connection origins bootstrap the configured canonical issuer without forwarding host credentials", async () => {
  const h = harness()
  const credentials = {
    ...h.credentials,
    serverUrl: "http://10.10.6.234:20080",
    bootstrap: async (authorize: string, transaction: string) => {
      h.network.push({
        url: "http://10.10.6.234:20080/api/client/auth/oidc-bootstrap",
        init: { body: JSON.stringify({ authorize_url: authorize, view_transaction: transaction }) },
      })
      return { code: "one-use-bootstrap" }
    },
  }
  await h.manager.open(credentials)
  const window = h.windows[0]
  const navigate = (url: string) =>
    window.webContents.emit("will-redirect", { preventDefault() {} }, url)
  navigate(
    "http://10.10.6.234:20080/oidc/authorize?redirect_uri=https%3A%2F%2Fmeet.test%2Fauth%2Fcallback",
  )
  assert.equal(h.network.length, 0, "connection origin is not the configured issuer")
  navigate(
    "https://chat.test/oidc/authorize?redirect_uri=https%3A%2F%2Fmeet.test%2Fauth%2Fcallback",
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(h.network.length, 1)
  assert.equal(h.network[0].url, "http://10.10.6.234:20080/api/client/auth/oidc-bootstrap")
  assert.equal(h.network[0].init.headers, undefined, "the window only calls the SDK bootstrap API")
  assert.equal(window.urls.at(-1).url, "https://chat.test/oidc/native-session")
  assert.equal(Object.keys(h.handlers.bootstrapHeaders).length, 0)
  const post = window.urls.at(-1).options.postData[0].bytes.toString()
  assert.match(post, /code=one-use-bootstrap/)
  assert.equal(post.includes("host-token"), false)
  h.handlers.completeBootstrap()
  await new Promise((resolve) => setImmediate(resolve))
  h.manager.closeAll()
})

test("invalid identity configuration cannot select an arbitrary bootstrap destination", async () => {
  for (const identity_origin of [
    "http://identity.test",
    "https://u:p@identity.test",
    "https://identity.test/path",
    "https://identity.test?query=1",
    "https://identity.test#fragment",
  ]) {
    const h = harness()
    await assert.rejects(
      h.manager.open({
        ...h.credentials,
        launch: async () => ({ url: "https://meet.test", enabled: true, identity_origin }),
      }),
      /身份服务地址无效/,
    )
    assert.equal(h.windows.length, 0)
    assert.equal(h.network.length, 0)
  }
})

test("audio and video calls grow after entering the room and respect subsequent user sizing", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials, "/", { media_mode: "video" })
    const window = h.windows[0]
    assert.equal(window.options.width, 560)
    window.active = true
    await h.layout()
    assert.equal(window.sizes.length, 0) // Loading/auth pages do not choose a call layout.
    window.mode = "video"
    await h.layout()
    assert.deepEqual(window.sizes, [[960, 640]])
    await h.layout()
    assert.equal(window.sizes.length, 1) // Never fight a user's subsequent resize.
    window.mode = "audio"
    await h.layout()
    assert.deepEqual(window.sizes.at(-1), [960, 640])
  } finally {
    h.manager.closeAll()
  }
})

test("Windows offers both hover-window selection and preview cards", async () => {
  const h = harness(false, "win32")
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    assert.ok(
      window.options.webPreferences.additionalArguments.includes("--magicmeet-native-picker=true"),
    )
    let executable: string | undefined
    h.setNativePlan(async (path) => {
      executable = path
      return { kind: "window", id: 55 }
    })
    h.captureSources.push({ id: "window:55:0", name: "Test window" })
    const configure = [...h.captureIPC.values()][0]
    configure({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "native")
    const results: any[] = []
    await h.handlers.display(
      { frame: window.webContents.mainFrame, audioRequested: true },
      (value: any) => results.push(value),
    )
    assert.equal(executable, "windows")
    assert.deepEqual(results, [{ video: h.captureSources[0], audio: "loopback" }])
    configure({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "preview")
    assert.equal(h.handlers.displayOptions.useSystemPicker, false)
  } finally {
    h.manager.closeAll()
  }
})

test("manual sizing of the invitation window is preserved when entering a meeting", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials, "/", { media_mode: "video" })
    const window = h.windows[0]
    assert.equal(window.options.resizable, true)
    window.getBounds = () => ({ x: 50, y: 50, width: 720, height: 600 })
    window.emit("resize")
    window.active = true
    window.mode = "video"
    await h.layout()
    assert.equal(window.sizes.length, 0)
    window.mode = "audio"
    await h.layout()
    assert.equal(window.sizes.length, 0)
  } finally {
    h.manager.closeAll()
  }
})

test("small video uses the existing meeting window, stays on top, and restores bounds", async () => {
  const h = harness()
  try {
    await h.manager.open(h.credentials)
    const window = h.windows[0]
    const initialURL = window.urls.at(-1).url
    let bounds = { x: -1120, y: 80, width: 900, height: 620 }
    let alwaysOnTop = false
    const limits: number[][] = []
    window.getNormalBounds = () => ({ ...bounds })
    window.getBounds = () => ({ ...bounds })
    window.isAlwaysOnTop = () => alwaysOnTop
    window.setAlwaysOnTop = (value: boolean) => {
      alwaysOnTop = value
    }
    window.setMinimumSize = (...size: number[]) => limits.push(size)
    const ratios: number[] = []
    window.setAspectRatio = (ratio: number) => ratios.push(ratio)
    window.setBounds = (value: typeof bounds) => {
      bounds = value
    }
    window.unmaximize = () => {}
    window.maximize = () => {}
    const setMini = [...h.captureIPC.entries()].find(([channel]) =>
      channel.endsWith(":presentation"),
    )![1]
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    // The test display also supplies desktop coordinates, including negative origins.
    await setMini(event, true)
    assert.equal(h.windows.length, 1)
    assert.equal(alwaysOnTop, true)
    assert.equal(bounds.width, 360)
    assert.equal(bounds.height, 203)
    assert.equal(window.options.frame, false)
    assert.equal(ratios.at(-1), 16 / 9)
    assert.equal(window.cleanupCalls, 0)
    assert.equal(window.urls.at(-1).url, initialURL)
    window.active = true
    window.mode = "video"
    await h.layout()
    assert.equal(bounds.width, 360, "automatic room layout must not enlarge the small window")
    const move = [...h.captureIPC.entries()].find(([channel]) => channel.endsWith(":move"))![1]
    const initialSmall = { ...bounds }
    move(event, { phase: "start", x: 100, y: 100 })
    move(event, { phase: "move", x: 0, y: -50 })
    assert.equal(bounds.x, initialSmall.x - 100)
    assert.equal(bounds.y, initialSmall.y - 150)
    move(event, { phase: "end", x: 0, y: -50 })
    await assert.rejects(
      async () => move({ ...event, senderFrame: {} }, { phase: "start", x: 0, y: 0 }),
      /无效/,
    )
    await assert.rejects(async () => move(event, { phase: "move", x: NaN, y: 0 }), /无效/)
    await setMini(event, false)
    assert.equal(ratios.at(-1), 0)
    assert.deepEqual(JSON.parse(JSON.stringify(bounds)), {
      x: -1120,
      y: 80,
      width: 900,
      height: 620,
    })
    assert.equal(alwaysOnTop, false)
    assert.deepEqual(limits.at(-1), [360, 320])
    await assert.rejects(async () => setMini({ ...event, senderFrame: {} }, true), /无效/)
    await assert.rejects(async () => setMini(event, "mini"), /无效/)
  } finally {
    h.manager.closeAll()
  }
  assert.equal(h.captureIPC.size, 0)
})
