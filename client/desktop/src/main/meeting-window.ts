import { integrationErrorMessage } from "../../../shared/integration-error"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { release } from "node:os"
import {
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeTheme,
  screen,
  type WebContents,
} from "electron"
import { acquireMeetingBrowser } from "./meeting-browser-session"
import { meetingPageURL, type MeetingLaunch } from "../../../shared/meeting-page"
import { createRTCDisplayMediaHandler, orderDisplaySources } from "./rtc-display-capture"
import { selectNativeScreenSource, type NativeScreenSelection } from "./rtc-native-screen-picker"
import { selectWindowsScreenSource } from "./rtc-windows-screen-picker"
import { selectX11ScreenSource, supportsX11ScreenPicker } from "./rtc-linux-screen-picker"

class MeetingRendererUnavailable extends Error {}

// Injected by the host so the remote page's CSP need not allow inline styles.
const fallbackWindowChromeCSS = `
html.magicchat-host-window-controls { --meeting-window-top:32px;padding-top:32px!important;box-sizing:border-box!important }
html.magicchat-host-window-controls body { margin:0!important;min-height:0!important;height:calc(100dvh - 32px)!important }
html.magicchat-host-window-controls #root { height:100%!important;overflow:auto!important }
#magicchat-meeting-window-controls:not([hidden]) { display:flex!important;position:fixed!important;inset:0 0 auto 0!important;height:32px!important;z-index:2147483647!important;align-items:center!important;background:Canvas!important;color:CanvasText!important;font:12px system-ui!important;-webkit-app-region:drag }
#magicchat-meeting-window-controls[hidden] { display:none!important }
#magicchat-meeting-window-controls span { flex:1!important;padding-left:12px!important }
#magicchat-meeting-window-controls button { all:unset;box-sizing:border-box!important;width:44px!important;height:32px!important;text-align:center!important;cursor:pointer!important;font:18px system-ui!important;-webkit-app-region:no-drag }
#magicchat-meeting-window-controls button:hover { background:color-mix(in srgb,CanvasText 12%,Canvas)!important }
#magicchat-meeting-window-controls button:focus-visible { outline:2px solid Highlight!important;outline-offset:-2px!important }
`

/** A crashed WebContents can stay alive and leave executeJavaScript pending. */
async function executeBeforeClose(contents: WebContents, script: string) {
  if (contents.isCrashed()) throw new MeetingRendererUnavailable()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onGone: () => void = () => {}
  try {
    return await new Promise<unknown>((resolve, reject) => {
      onGone = () => reject(new MeetingRendererUnavailable())
      contents.once("render-process-gone", onGone)
      timer = setTimeout(onGone, 10000)
      contents.executeJavaScript(script).then(resolve, reject)
    })
  } finally {
    clearTimeout(timer)
    contents.removeListener("render-process-gone", onGone)
  }
}

function selectDisplaySource(
  parent: BrowserWindow,
  sources: Electron.DesktopCapturerSource[],
  signal: AbortSignal,
): Promise<Electron.DesktopCapturerSource | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    let settled = false
    const picker = new BrowserWindow({
      parent,
      modal: true,
      width: 820,
      height: 620,
      minWidth: 620,
      minHeight: 420,
      resizable: true,
      show: false,
      title: "共享屏幕",
      backgroundColor: "#242424",
      webPreferences: {
        preload: join(__dirname, "../preload/meetingPreview.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    const finish = (source?: Electron.DesktopCapturerSource, error?: Error) => {
      if (settled) return
      settled = true
      parent.removeListener("closed", cancel)
      signal.removeEventListener("abort", cancel)
      if (error) reject(error)
      else resolve(source)
      if (!picker.isDestroyed()) picker.destroy()
    }
    const cancel = () => finish()
    const unavailable = () => finish(undefined, new Error("无法打开共享预览，请重试"))
    parent.once("closed", cancel)
    signal.addEventListener("abort", cancel, { once: true })
    const navigate = (event: Electron.Event, url: string) => {
      event.preventDefault()
      if (!url.startsWith("magicmeet-picker://")) return
      const target = new URL(url)
      const action =
        target.hostname === "cancel"
          ? "cancel"
          : target.hostname === "select"
            ? target.searchParams.get("id")
            : undefined
      finish(action === "cancel" ? undefined : sources.find((source) => source.id === action))
    }
    picker.webContents.on("will-navigate", navigate)
    picker.webContents.on("before-input-event", (event, input) => {
      if (input.key === "Escape") {
        event.preventDefault()
        finish()
      }
    })
    picker.webContents.setWindowOpenHandler(({ url }) => {
      navigate({ preventDefault() {} } as Electron.Event, url)
      return { action: "deny" }
    })
    picker.on("closed", () => finish())
    picker.webContents.once("render-process-gone", unavailable)
    picker.webContents.ipc.handle("meeting-preview:load", (event, index: unknown) => {
      if (settled || event.senderFrame !== picker.webContents.mainFrame) return undefined
      if (index === undefined) return sources.map(({ id, name }) => ({ id, name }))
      if (typeof index === "number" && Number.isSafeInteger(index))
        return sources[index]?.thumbnail.toPNG()
      return undefined
    })
    void picker
      .loadFile(join(__dirname, "../meeting-preview/index.html"))
      .then(() => {
        if (!settled) picker.show()
      })
      .catch(unavailable)
  })
}

export class MeetingWindow {
  private entry: { targetId: string; origin: string; window: BrowserWindow } | undefined
  // Keep one in-memory account lease across ordinary window closes. Explicit
  // invalidation releases it, so login cookies/cache never cross accounts.
  private browserLease: { key: string; release: () => void } | undefined
  private launchHint: { targetId: string; value: MeetingLaunch } | undefined
  private theme: "light" | "dark" | "system" = "system"
  rememberConfiguration(targetId: string, value: MeetingLaunch) {
    this.launchHint = value.enabled && value.url ? { targetId, value: { ...value } } : undefined
  }
  constructor(
    private readonly getTheme: () => Promise<"light" | "dark" | "system"> = async () => "system",
    private readonly capturePreload = join(__dirname, "../preload/meetingCapture.cjs"),
    private readonly captureHelper = join(
      __dirname,
      "../native/MagicChatScreenPicker.app/Contents/MacOS/MagicChatScreenPicker",
    ).replace("app.asar/", "app.asar.unpacked/"),
  ) {
    void Promise.resolve()
      .then(() => this.getTheme())
      .then((theme) => {
        this.theme = theme
      })
      .catch(() => {})
  }

  async syncTheme(theme: "light" | "dark" | "system") {
    this.theme = theme
    const entry = this.entry
    if (!entry || entry.window.isDestroyed()) return
    await entry.window.webContents.executeJavaScriptInIsolatedWorld(1003, [
      {
        code: `if (location.origin === ${JSON.stringify(entry.origin)}) document.documentElement.dataset.theme = ${JSON.stringify(theme)};`,
      },
    ])
  }
  async open(
    credentials: {
      targetId: string
      serverUrl: string
      userId: string
      assertCurrent: () => Promise<void>
      bootstrap: (
        authorizeUrl: string,
        transaction: string,
        issuer: string,
      ) => Promise<{ code: string }>
      openMeeting: (path?: string, params?: Record<string, string>) => Promise<{ url: string }>
      launch: () => Promise<MeetingLaunch>
    },
    path = "/",
    params?: Record<string, string>,
  ): Promise<null> {
    const configurationTask = credentials.launch()
    void configurationTask.catch(() => {})
    const hint =
      !this.entry && this.launchHint?.targetId === credentials.targetId
        ? this.launchHint.value
        : undefined
    if (this.entry?.targetId === credentials.targetId) {
      this.entry.window.show()
      this.entry.window.focus()
    }
    // A verified hint is only for local paint. Do not put theme storage or SDK
    // initialization ahead of that paint; both are checked before navigation.
    const themeTask = this.getTheme().catch(() => "system" as const)
    const configuration = hint ?? (await configurationTask)
    const theme = hint ? this.theme : await themeTask
    if (!configuration.enabled || !configuration.url) throw new Error("会议服务尚未配置")
    const target = new URL(meetingPageURL(configuration.url, path, params))
    target.searchParams.set("compact", "1")
    const destination = target.href
    const origin = target.origin
    const identity = new URL(configuration.identity_origin)
    if (
      identity.protocol !== "https:" ||
      identity.username ||
      identity.password ||
      identity.pathname !== "/" ||
      identity.search ||
      identity.hash
    )
      throw new Error("会议身份服务地址无效")
    const issuer = identity.origin
    const browserKey = JSON.stringify([credentials.targetId, origin, issuer])
    const previousEntry = this.entry
    const previousLease = this.browserLease
    if (!hint || previousEntry || previousLease) {
      await credentials.assertCurrent()
      if (this.entry !== previousEntry || this.browserLease !== previousLease) return null
    }
    if (this.browserLease && this.browserLease.key !== browserKey) this.closeAll()
    if (this.entry && this.entry.targetId !== credentials.targetId) this.closeAll()
    if (this.entry) {
      const existing = this.entry
      existing.window.show()
      existing.window.focus()
      // Unknown/loading pages stay put until the meeting site reports its state.
      const active = await existing.window.webContents
        .executeJavaScript("window.__magicMeetActive")
        .catch(() => undefined)
      if (this.entry !== existing || existing.window.isDestroyed()) return null
      await credentials.assertCurrent()
      if (this.entry !== existing || existing.window.isDestroyed()) return null
      if (active !== false) return null
      if (existing.origin === origin) {
        if (existing.window.webContents.getURL() !== destination)
          await existing.window.loadURL(destination)
        return null
      }
      this.closeAll()
    }
    if (!this.browserLease) {
      const retained = acquireMeetingBrowser(credentials.targetId, origin)
      this.browserLease = { key: browserKey, release: retained.release }
    }
    const browser = acquireMeetingBrowser(credentials.targetId, origin)
    const isolated = browser.session
    const captureChannel = `magicmeet:capture-mode:${randomUUID()}`
    const osVersion = release().split(".").map(Number)
    const nativePicker =
      process.platform === "win32" ||
      supportsX11ScreenPicker() ||
      (process.platform === "darwin" &&
        (osVersion[0] > 24 || (osVersion[0] === 24 && osVersion[1] >= 2)))
    const dark = theme === "dark" || (theme === "system" && nativeTheme.shouldUseDarkColors)
    // Paint locally before touching the RP/identity network. The same window
    // and isolated browser then navigate to the authenticated meeting page.
    const loadingURL =
      "data:text/html;charset=utf-8," +
      encodeURIComponent(`<!doctype html>
<html lang="zh-CN" style="color-scheme:${dark ? "dark" : "light"}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>会议</title><style>body{margin:0;background:${dark ? "#1e1e1e" : "#f7f7f7"};color:${dark ? "#a3a3a3" : "#737373"};font:13px/18px system-ui}
#root{height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px}p{margin:0}.spinner{box-sizing:border-box;width:22px;height:22px;border:2px solid #8884;border-top-color:#0d9488;border-radius:50%;animation:spin .8s linear infinite;animation-delay:var(--meeting-loading-delay,0ms)}@keyframes spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.spinner{animation:none}}</style></head>
<body><main id="root" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><p>正在加载会议…</p></main></body></html>`)
    const window = new BrowserWindow({
      width: 560,
      height: 580,
      minWidth: 360,
      minHeight: 320,
      resizable: true,
      title: "会议",
      backgroundColor: dark ? "#1e1e1e" : "#f7f7f7",
      frame: false,
      show: false,
      webPreferences: {
        preload: this.capturePreload,
        additionalArguments: [
          `--magicmeet-capture-channel=${captureChannel}`,
          `--magicmeet-native-picker=${nativePicker}`,
          `--magicmeet-theme=${theme}`,
        ],
        session: isolated,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    })
    this.entry = { targetId: credentials.targetId, origin, window }
    window.once("ready-to-show", () => {
      if (!window.isDestroyed()) window.show()
    })
    // Session callbacks can outlive a BrowserWindow when inline settings retain
    // the same session. Never read a destroyed window's webContents getter.
    const contents = window.webContents
    contents.on("dom-ready", () => {
      if (!contents.isDestroyed()) void contents.insertCSS(fallbackWindowChromeCSS).catch(() => {})
    })
    const contentsId = contents.id
    const trusted = () =>
      !window.isDestroyed() &&
      !contents.isDestroyed() &&
      new URL(contents.getURL() || origin).origin === origin
    let presentation: "audio" | "video" | undefined
    let miniPresentation = false
    let presentationPending = false
    let savedPresentation:
      | {
          bounds: Electron.Rectangle
          maximized: boolean
          fullScreen: boolean
          alwaysOnTop: boolean
        }
      | undefined
    const setMiniPresentation = async (mini: boolean) => {
      if (mini === miniPresentation) return
      if (presentationPending) throw new Error("正在切换会议窗口，请稍后重试")
      presentationPending = true
      try {
        if (mini) {
          savedPresentation = {
            bounds: window.getNormalBounds(),
            maximized: window.isMaximized(),
            fullScreen: window.isFullScreen(),
            alwaysOnTop: window.isAlwaysOnTop(),
          }
          if (savedPresentation.fullScreen) {
            await new Promise<void>((resolve, reject) => {
              const done = () => {
                clearTimeout(timer)
                resolve()
              }
              const timer = setTimeout(() => {
                window.removeListener("leave-full-screen", done)
                reject(new Error("无法退出全屏，请退出全屏后重试"))
              }, 3000)
              window.once("leave-full-screen", done)
              window.setFullScreen(false)
            })
          }
          if (window.isDestroyed()) return
          if (window.isMaximized()) window.unmaximize()
          miniPresentation = true
          const area = screen.getDisplayMatching(window.getBounds()).workArea
          const width = Math.min(360, area.width)
          const height = Math.min(Math.round((width * 9) / 16), area.height)
          window.setMinimumSize(Math.min(240, width), Math.min(135, height))
          window.setAspectRatio(16 / 9)
          window.setBounds({
            x: area.x + area.width - width - Math.min(16, area.width - width),
            y: area.y + area.height - height - Math.min(16, area.height - height),
            width,
            height,
          })
          window.setAlwaysOnTop(true)
        } else {
          miniPresentation = false
          window.setAspectRatio(0)
          window.setMinimumSize(360, 320)
          window.setAlwaysOnTop(savedPresentation?.alwaysOnTop ?? false)
          if (savedPresentation) {
            const area = screen.getDisplayMatching(savedPresentation.bounds).workArea
            const width = Math.min(savedPresentation.bounds.width, area.width)
            const height = Math.min(savedPresentation.bounds.height, area.height)
            window.setBounds({
              width,
              height,
              x: Math.max(
                area.x,
                Math.min(savedPresentation.bounds.x, area.x + area.width - width),
              ),
              y: Math.max(
                area.y,
                Math.min(savedPresentation.bounds.y, area.y + area.height - height),
              ),
            })
            if (savedPresentation.maximized) window.maximize()
            if (savedPresentation.fullScreen) window.setFullScreen(true)
          }
          savedPresentation = undefined
        }
      } finally {
        presentationPending = false
      }
    }
    let userResized = false
    let automaticSize = { width: 560, height: 580 }
    window.on("resize", () => {
      const { width, height } = window.getBounds()
      if (width !== automaticSize.width || height !== automaticSize.height) userResized = true
    })
    let checkingLayout = false
    const layoutTimer = setInterval(() => {
      if (checkingLayout || !trusted()) return
      checkingLayout = true
      void window.webContents
        .executeJavaScript("({active:window.__magicMeetActive,mode:window.__magicMeetMediaMode})")
        .then((value: { active?: boolean; mode?: string }) => {
          if (
            window.isDestroyed() ||
            !trusted() ||
            !value ||
            value.active !== true ||
            !["audio", "video"].includes(value.mode ?? "") ||
            presentation === value.mode
          )
            return
          presentation = value.mode as "audio" | "video"
          if (
            miniPresentation ||
            presentationPending ||
            userResized ||
            window.isMaximized() ||
            window.isFullScreen()
          )
            return
          const area = screen.getDisplayMatching(window.getBounds()).workAreaSize
          automaticSize = {
            width: Math.min(960, area.width - 32),
            height: Math.min(640, area.height - 32),
          }
          window.setSize(automaticSize.width, automaticSize.height)
          window.center()
        })
        .catch(() => undefined)
        .finally(() => {
          checkingLayout = false
        })
    }, 750)
    layoutTimer.unref()
    isolated.setPermissionRequestHandler((requestContents, permission, callback, details) => {
      callback(
        trusted() &&
          requestContents === contents &&
          details.isMainFrame &&
          ["media", "display-capture", "fullscreen", "clipboard-sanitized-write"].includes(
            permission,
          ),
      )
    })
    isolated.setPermissionCheckHandler(
      (requestContents, permission, _origin, details) =>
        trusted() &&
        requestContents === contents &&
        details.isMainFrame === true &&
        ["media", "display-capture", "fullscreen", "clipboard-sanitized-write"].includes(
          permission,
        ),
    )
    let captureMode: "native" | "preview" = "preview"
    let captureTask: AbortController | undefined
    const cancelCapture = () => {
      captureTask?.abort()
      captureTask = undefined
    }
    contents.on("render-process-gone", cancelCapture)
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame) return
      cancelCapture()
      if (!isSameDocument) captureMode = "preview"
    })
    const captureHandler = createRTCDisplayMediaHandler({
      platform: process.platform,
      isMainFrame: (frame) => trusted() && frame === contents.mainFrame,
      onSelectionError: (error) => {
        void dialog
          .showMessageBox(window, {
            type: "error",
            message: integrationErrorMessage(error, "无法选择共享来源，请重试"),
          })
          .catch(() => undefined)
      },
      selectSource: async () => {
        cancelCapture()
        const task = new AbortController()
        captureTask = task
        try {
          let selected: NativeScreenSelection | undefined
          let nativeFailure: Error | undefined
          if (captureMode === "native") {
            try {
              selected =
                process.platform === "win32"
                  ? await selectWindowsScreenSource(task.signal)
                  : process.platform === "linux"
                    ? await selectX11ScreenSource(task.signal)
                    : await selectNativeScreenSource(this.captureHelper, task.signal)
              if (!selected) return undefined
            } catch (error) {
              nativeFailure = new Error(integrationErrorMessage(error, "窗口选择失败，请重试"))
            }
          }
          if (task.signal.aborted || !trusted()) return undefined
          let sources: Electron.DesktopCapturerSource[]
          try {
            sources = orderDisplaySources(
              await desktopCapturer.getSources({
                types: ["screen", "window"],
                thumbnailSize: { width: 320, height: 180 },
                fetchWindowIcons: true,
              }),
            )
          } catch {
            // Electron also rejects getSources when the Wayland portal is dismissed.
            if (nativeFailure && !task.signal.aborted && trusted()) throw nativeFailure
            return undefined
          }
          if (task.signal.aborted || !trusted()) return undefined
          if (!sources.length) {
            if (nativeFailure) throw nativeFailure
            return undefined
          }
          if (selected) {
            const { kind, id } = selected
            const source = sources.find((source) =>
              kind === "screen"
                ? source.display_id === String(id)
                : source.id.startsWith(`window:${id}:`) && !source.id.endsWith(":s"),
            )
            if (source) return source
          } else if (
            process.platform === "linux" &&
            sources.length === 1 &&
            /^(screen|window):-?\d+:-?\d+:s$/.test(sources[0].id)
          ) {
            // Chromium marks sources picked via a delegated capture session with :s.
            return sources[0]
          }
          const source = await selectDisplaySource(window, sources, task.signal)
          return !task.signal.aborted && trusted() ? source : undefined
        } finally {
          if (captureTask === task) captureTask = undefined
        }
      },
    })
    isolated.setDisplayMediaRequestHandler(captureHandler, {
      // The helper owns native UI so aborting a meeting can dismiss it.
      useSystemPicker: false,
    })
    ipcMain.handle(captureChannel, (event, mode: unknown) => {
      if (!trusted() || event.sender !== contents || event.senderFrame !== contents.mainFrame)
        throw new Error("无效的共享窗口")
      if (mode === "cancel") {
        cancelCapture()
        return
      }
      if (mode !== "native" && mode !== "preview") throw new Error("无效的共享方式")
      if (mode === "native" && !nativePicker) throw new Error("当前系统不支持移动到窗口选择")
      captureMode = mode
    })
    let presentationTask = Promise.resolve()
    ipcMain.handle(captureChannel + ":presentation", async (event, mini: unknown) => {
      if (
        !trusted() ||
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        typeof mini !== "boolean"
      )
        throw new Error("无效的会议窗口请求")
      const task = presentationTask.then(async () => {
        if (!trusted()) throw new Error("会议窗口已关闭")
        await setMiniPresentation(mini)
      })
      presentationTask = task.catch(() => {})
      await task
    })
    ipcMain.handle(captureChannel + ":window", (event, action: unknown) => {
      if (
        window.isDestroyed() ||
        contents.isDestroyed() ||
        (contents.getURL() !== loadingURL &&
          ![origin, issuer].includes(new URL(contents.getURL() || origin).origin)) ||
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame
      )
        throw new Error("无效的会议窗口请求")
      if (action === "close") window.close()
      else if (action === "minimize") window.minimize()
      else if (action === "maximize") {
        if (miniPresentation) return
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
      } else throw new Error("无效的窗口操作")
    })
    let moveOrigin: { x: number; y: number; bounds: Electron.Rectangle } | undefined
    ipcMain.handle(captureChannel + ":move", (event, value: unknown) => {
      if (
        !trusted() ||
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        !miniPresentation
      )
        throw new Error("无效的小窗移动请求")
      if (!value || typeof value !== "object") throw new Error("无效的移动参数")
      const point = value as { phase: string; x: number; y: number }
      if (
        !["start", "move", "end"].includes(point.phase) ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        Math.abs(point.x) > 100000 ||
        Math.abs(point.y) > 100000
      )
        throw new Error("无效的移动参数")
      if (point.phase === "start")
        moveOrigin = { x: point.x, y: point.y, bounds: window.getBounds() }
      else if (point.phase === "end") moveOrigin = undefined
      else if (moveOrigin) {
        const bounds = {
          ...moveOrigin.bounds,
          x: Math.round(moveOrigin.bounds.x + point.x - moveOrigin.x),
          y: Math.round(moveOrigin.bounds.y + point.y - moveOrigin.y),
        }
        const area = screen.getDisplayMatching(bounds).workArea
        window.setBounds({
          ...bounds,
          x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
          y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)),
        })
      }
    })
    let bootstrapping = false
    let initialNavigationReplaced = false
    let consumed = true
    let resumedAuthorization: string | undefined
    let recovering = false
    let recoveryStopped = false
    let account: string | undefined
    let attempts = 0
    let retryAt = 0
    const loginURL = (destination: string) => {
      const target = new URL(destination)
      return (
        origin +
        "/auth/launch?" +
        new URLSearchParams({ return_to: target.pathname + target.search })
      )
    }
    const checkSession = async () => {
      if (recovering || recoveryStopped || bootstrapping || window.isDestroyed()) return
      const current = window.webContents.getURL()
      const url = new URL(current || origin)
      if (
        url.origin !== origin ||
        (url.pathname !== "/" && !/^\/meetings\/[a-f0-9-]{36}$/i.test(url.pathname))
      )
        return
      recovering = true
      try {
        const value = (await window.webContents.executeJavaScriptInIsolatedWorld(1003, [
          {
            code: `(async () => {
            if (location.origin !== ${JSON.stringify(origin)}) return null;
            const response = await fetch('/api/v1/me', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
            if (!response.ok) return null;
            const value = await response.json();
            return { account: value.user?.id ?? null };
          })()`,
          },
        ])) as { account: string | null } | null
        if (
          !value ||
          window.isDestroyed() ||
          recoveryStopped ||
          window.webContents.getURL() !== current
        )
          return
        if (value.account) {
          if (account && value.account !== account) recoveryStopped = true
          account = value.account
          return
        }
        // Never reload an active call, silently repair an account switch, or
        // confuse a network failure with logout. Explicit logout stops recovery.
        if (!account || attempts >= 3 || Date.now() < retryAt) return
        // Page-owned state lives in the main world; isolated worlds only share
        // DOM, not JavaScript globals. Unknown activity always blocks reload.
        const active = await window.webContents.executeJavaScript("window.__magicMeetActive")
        if (active !== false) return
        attempts++
        retryAt = Date.now() + (attempts === 1 ? 30000 : 120000)
        await credentials.assertCurrent()
        if (this.entry?.window !== window || window.isDestroyed() || recoveryStopped) return
        if ((await window.webContents.executeJavaScript("window.__magicMeetActive")) !== false)
          return
        await window.loadURL(loginURL(current))
      } catch {
        // The intercepted OIDC load owns authentication error reporting.
      } finally {
        recovering = false
      }
    }
    const recoveryTimer = setInterval(() => void checkSession(), 15000)
    recoveryTimer.unref()
    window.webContents.on("did-finish-load", () => {
      void this.getTheme()
        .then((theme) => this.syncTheme(theme))
        .catch(() => undefined)
      void checkSession()
    })
    window.on("focus", () => void checkSession())
    const stopHeaders = browser.onHeaders(contentsId, (details, done) => {
      const url = new URL(details.url)
      if (
        details.webContentsId === contentsId &&
        ((url.origin === origin && url.pathname === "/auth/logout" && details.method === "POST") ||
          (url.origin === issuer && url.pathname === "/oidc/logout"))
      )
        recoveryStopped = true
      if (
        url.origin === issuer &&
        url.pathname === "/oidc/native-session" &&
        details.method === "POST" &&
        bootstrapping &&
        !consumed &&
        details.webContentsId === contentsId &&
        details.resourceType === "mainFrame"
      ) {
        consumed = true
        for (const key of Object.keys(details.requestHeaders))
          if (["origin", "sec-fetch-site"].includes(key.toLowerCase()))
            delete details.requestHeaders[key]
      }
      done({ requestHeaders: details.requestHeaders })
    })
    const navigate = (event: Electron.Event, raw: string, redirected = false) => {
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        event.preventDefault()
        return
      }
      if (url.origin === origin) return
      // NativeSession redirects to the exact authorize query bound to its
      // one-use cookie. Let that single redirect finish before intercepting
      // any subsequent authorization attempt.
      if (redirected && bootstrapping && consumed && url.href === resumedAuthorization) {
        resumedAuthorization = undefined
        return
      }
      event.preventDefault()
      if (url.origin !== issuer || url.pathname !== "/oidc/authorize" || bootstrapping) return
      try {
        if (new URL(url.searchParams.get("redirect_uri") ?? "").origin !== origin) return
      } catch {
        return
      }
      bootstrapping = true
      initialNavigationReplaced = true
      void (async () => {
        const transaction = randomUUID()
        const value = await credentials.bootstrap(url.href, transaction, issuer)
        await credentials.assertCurrent()
        if (!value.code || window.isDestroyed()) throw new Error("会议自动登录失败")
        consumed = false
        resumedAuthorization = url.href
        await window.loadURL(issuer + "/oidc/native-session", {
          postData: [
            {
              type: "rawData",
              bytes: Buffer.from(
                new URLSearchParams({ code: value.code, view_transaction: transaction }).toString(),
              ),
            },
          ],
          extraHeaders: "Content-Type: application/x-www-form-urlencoded",
        })
      })()
        .catch((error) => {
          if (!window.isDestroyed())
            void dialog.showMessageBox(window, {
              type: "error",
              message: integrationErrorMessage(error, "会议自动登录失败"),
            })
        })
        .finally(() => {
          bootstrapping = false
          resumedAuthorization = undefined
          consumed = true
        })
    }
    window.webContents.on("will-navigate", navigate)
    window.webContents.on("will-redirect", (event, url) => navigate(event, url, true))
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    let closingWindow = false
    let confirmedLegacyClose = false
    window.on("close", (event) => {
      if (!trusted()) return
      event.preventDefault()
      if (closingWindow) return
      closingWindow = true
      void (async () => {
        const active = await executeBeforeClose(contents, "window.__magicMeetActive")
        if (window.isDestroyed()) return
        if (active === true) {
          const choice = await dialog.showMessageBox(window, {
            type: "question",
            message: "确定离开会议并关闭窗口？",
            buttons: ["继续会议", "离开会议"],
            cancelId: 0,
            defaultId: 0,
          })
          if (choice.response !== 1 || window.isDestroyed()) return
        }
        // Keep the renderer alive until in-flight joins, media teardown and
        // the authenticated leave have settled. Destroying on beforeunload
        // aborts that request and leaves the account reserved on the server.
        const cleanedUp = await executeBeforeClose(
          contents,
          `(async () => {
          if (typeof window.__magicMeetClose !== 'function') return false;
          await window.__magicMeetClose();
          return true;
        })()`,
        )
        if (window.isDestroyed()) return
        if (cleanedUp === true) {
          window.destroy()
        } else {
          // Older pages use Chromium's unload lifecycle instead of a cleanup hook.
          confirmedLegacyClose = active === true
          contents.close({ waitForBeforeUnload: true })
        }
      })()
        .catch(async (error) => {
          if (window.isDestroyed()) return
          if (error instanceof MeetingRendererUnavailable || contents.isCrashed()) {
            const choice = await dialog.showMessageBox(window, {
              type: "warning",
              message: "会议页面无响应，是否强制关闭窗口？",
              detail: "强制关闭后，会议状态可能需要片刻才能释放。",
              buttons: ["暂不关闭", "强制关闭"],
              cancelId: 0,
              defaultId: 0,
            })
            if (choice.response === 1 && !window.isDestroyed()) window.destroy()
          } else {
            await dialog.showMessageBox(window, {
              type: "error",
              message: integrationErrorMessage(error, "离开会议失败，请重试关闭窗口"),
            })
          }
        })
        .finally(() => {
          closingWindow = false
        })
    })
    window.webContents.on("will-prevent-unload", (event) => {
      if (confirmedLegacyClose) {
        confirmedLegacyClose = false
        event.preventDefault()
        return
      }
      if (
        dialog.showMessageBoxSync(window, {
          type: "question",
          message: "会议正在进行，确定关闭并离开？",
          buttons: ["继续会议", "离开"],
          cancelId: 0,
          defaultId: 0,
        }) === 1
      )
        event.preventDefault()
    })
    window.on("closed", () => {
      cancelCapture()
      contents.removeListener("render-process-gone", cancelCapture)
      ipcMain.removeHandler(captureChannel)
      ipcMain.removeHandler(captureChannel + ":presentation")
      ipcMain.removeHandler(captureChannel + ":window")
      ipcMain.removeHandler(captureChannel + ":move")
      clearInterval(layoutTimer)
      clearInterval(recoveryTimer)
      recoveryStopped = true
      if (this.entry?.window === window) this.entry = undefined
      stopHeaders()
      browser.release()
    })
    try {
      await window.loadURL(loadingURL)
      if (window.isDestroyed()) return null
      window.show()
      const currentConfiguration = await configurationTask
      if (window.isDestroyed()) return null
      await credentials.assertCurrent()
      if (window.isDestroyed() || this.entry?.window !== window) return null
      if (
        currentConfiguration.enabled !== configuration.enabled ||
        currentConfiguration.url !== configuration.url ||
        currentConfiguration.identity_origin !== configuration.identity_origin
      ) {
        this.closeAll()
        return this.open({ ...credentials, launch: async () => currentConfiguration }, path, params)
      }
      this.rememberConfiguration(credentials.targetId, currentConfiguration)
      await browser.waitForInitialization?.()
      if (window.isDestroyed()) return null
      await credentials.assertCurrent()
      if (window.isDestroyed() || this.entry?.window !== window) return null
      // Reuse a retained RP login; auth/launch starts the standard OIDC flow
      // through the host bootstrap only when that login is absent or expired.
      await window.loadURL(loginURL(destination))
    } catch (error) {
      if (window.isDestroyed()) return null
      // Cancelling an issuer redirect may reject the superseded load with
      // ERR_FAILED as well as ERR_ABORTED, depending on Electron/Chromium.
      // The bootstrap load owns error reporting once it replaces this request.
      if (initialNavigationReplaced && !window.isDestroyed()) {
        return null
      }
      if (!window.isDestroyed()) window.destroy()
      throw error
    }
    return null
  }
  closeAll() {
    const window = this.entry?.window
    this.entry = undefined
    if (window && !window.isDestroyed()) window.destroy()
    this.browserLease?.release()
    this.browserLease = undefined
    this.launchHint = undefined
  }
  canQuit() {
    if (!this.entry) return true
    return (
      dialog.showMessageBoxSync(this.entry.window, {
        type: "question",
        message: "退出应用会关闭会议窗口并中断连接。继续？",
        buttons: ["返回会议", "退出"],
        cancelId: 0,
        defaultId: 0,
      }) === 1
    )
  }
}
