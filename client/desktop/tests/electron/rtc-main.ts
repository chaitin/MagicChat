// Test-only Electron entry. Never imported by the application or its preloads.
import { app, BrowserWindow, ipcMain, powerSaveBlocker, systemPreferences } from "electron"
import { createServer } from "node:http"
import path from "node:path"
import { createRTCIncomingWindow } from "../../src/main/rtc-incoming-window"
import { DesktopRTCSystem } from "../../src/main/rtc-system"
import { bindRTCSystemLifecycle } from "../../src/main/rtc-system-lifecycle"
import { isAllowedMainWindowPermission } from "../../src/main/permission-policy"
import {
  RTC_SYSTEM_CHANNELS,
  type DesktopRTCAction,
  type DesktopRTCSystemState,
} from "../../src/shared/rtc-system"

const directory = process.env.RTC_ELECTRON_TEST_DIR!
const token = process.env.RTC_ELECTRON_TEST_TOKEN!
if (!directory || !token) throw new Error("test directory and token required")
app.setPath("userData", path.join(directory, "profile"))
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1")
app.commandLine.appendSwitch("remote-debugging-port", process.env.RTC_ELECTRON_TEST_CDP_PORT!)
if (process.env.RTC_ELECTRON_CALL_URL) app.commandLine.appendSwitch("mute-audio")
app.on("window-all-closed", () => {})

void app.whenReady().then(async () => {
  let activeTarget = "test-account"
  let incoming: BrowserWindow | null = null
  let lastBlocker: number | null = null
  let starts = 0
  let stops = 0
  let microphoneDeniedOutsideMain = false
  const actions: DesktopRTCAction[] = []
  const preload = path.resolve(__dirname, "../../src/preload/rtc-incoming.js")
  const main = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const physicalMicrophone = process.env.RTC_ELECTRON_REAL_MICROPHONE === "true"
  const callURL = process.env.RTC_ELECTRON_CALL_URL
  if (physicalMicrophone || callURL) {
    // macOS TCC still decides whether the physical device can actually open.
    main.webContents.session.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        callback(
          isAllowedMainWindowPermission(
            permission,
            contents === main.webContents,
            details.isMainFrame,
          ),
        )
      },
    )
    main.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
      isAllowedMainWindowPermission(permission, contents === main.webContents, details.isMainFrame),
    )
    if (callURL) {
      const target = new URL(callURL)
      if (
        target.hostname !== "127.0.0.1" ||
        target.protocol !== "http:" ||
        target.pathname !== "/tests/browser/rtc.html" ||
        target.searchParams.get("client") !== "desktop"
      )
        throw new Error("call test requires the loopback desktop fixture")
      await main.loadURL(target.href)
    } else await main.loadFile(path.join(directory, "microphone.html"))
    main.show()
  } else {
    await main.loadFile(path.join(directory, "csp.html"))
  }
  const system = new DesktopRTCSystem({
    isActiveTarget: (id) => id === activeTarget,
    createWindow: (call, action, closed) => {
      const window = createRTCIncomingWindow(preload, call, action, closed)
      incoming = window
      window.once("closed", () => {
        if (incoming === window) incoming = null
      })
      return window
    },
    preventSleep: () => {
      starts++
      lastBlocker = powerSaveBlocker.start("prevent-app-suspension")
      return lastBlocker
    },
    allowSleep: (id) => {
      stops++
      if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id)
    },
    backgroundThrottling: (enabled) => main.webContents.setBackgroundThrottling(enabled),
    action: (value) => actions.push(value),
  })
  const disposeLifecycle = bindRTCSystemLifecycle(system, () => main)
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end()
      return
    }
    try {
      let raw = ""
      for await (const chunk of request) {
        raw += chunk
        if (raw.length > 16384) throw new Error("request too large")
      }
      const input = raw ? JSON.parse(raw) : {}
      switch (request.url) {
        case "/sync":
          system.sync(input as DesktopRTCSystemState)
          break
        case "/dismiss":
          incoming?.close()
          break
        case "/reload-main":
          await new Promise<void>((resolve) => {
            main.webContents.once("did-finish-load", () => resolve())
            main.webContents.reload()
          })
          break
        case "/crash-main":
          await new Promise<void>((resolve) => {
            main.webContents.once("render-process-gone", () => resolve())
            main.webContents.forcefullyCrashRenderer()
          })
          break
        case "/account":
          activeTarget = String(input.target)
          system.tick()
          break
        case "/clear":
          system.clear(String(input.targetId), String(input.controllerId))
          break
        case "/untrusted-action": {
          const other = new BrowserWindow({
            show: false,
            webPreferences: { preload, sandbox: true, contextIsolation: true },
          })
          let observer: ((event: Electron.IpcMainEvent) => void) | undefined
          let timeout: ReturnType<typeof setTimeout> | undefined
          try {
            await other.loadURL("data:text/html,<title>Untrusted test window</title>")
            const delivered = new Promise<void>((resolve, reject) => {
              observer = (event) => {
                if (event.sender === other.webContents) resolve()
              }
              ipcMain.on(RTC_SYSTEM_CHANNELS.incomingAction, observer)
              timeout = setTimeout(() => reject(new Error("untrusted IPC was not delivered")), 3000)
            })
            await other.webContents.executeJavaScript("window.rtcIncoming.action('accept')")
            await delivered
          } finally {
            clearTimeout(timeout)
            if (observer) ipcMain.removeListener(RTC_SYSTEM_CHANNELS.incomingAction, observer)
            other.destroy()
          }
          break
        }
        case "/untrusted-microphone": {
          if (!physicalMicrophone) throw new Error("physical microphone test not enabled")
          const other = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
          try {
            await other.loadFile(path.join(directory, "microphone.html"))
            const result = await other.webContents.executeJavaScript(
              "navigator.mediaDevices.getUserMedia({audio:true,video:false}).then(stream=>{stream.getTracks().forEach(track=>track.stop());return 'unexpected-grant'}).catch(error=>error.name)",
            )
            microphoneDeniedOutsideMain = result === "NotAllowedError"
            if (!microphoneDeniedOutsideMain)
              throw new Error("non-main window microphone request: " + result)
          } finally {
            other.destroy()
          }
          break
        }
        case "/stop":
          disposeLifecycle()
          response.end("{}")
          server.close()
          app.quit()
          return
        case "/state":
          break
        default:
          response.writeHead(404).end()
          return
      }
      const window = incoming && !incoming.isDestroyed() ? incoming : null
      // Electron exposes this runtime inspection method without declaring it
      // in electron.d.ts; keep its use confined to the opt-in test binary.
      const preferences = window
        ? (
            window.webContents as typeof window.webContents & {
              getLastWebPreferences(): Electron.WebPreferences
            }
          ).getLastWebPreferences()
        : null
      response.setHeader("Content-Type", "application/json")
      response.end(
        JSON.stringify({
          actions,
          starts,
          stops,
          powerActive: lastBlocker !== null && powerSaveBlocker.isStarted(lastBlocker),
          throttling: main.webContents.getBackgroundThrottling(),
          incoming: window
            ? {
                visible: window.isVisible(),
                alwaysOnTop: window.isAlwaysOnTop(),
                sandbox: preferences?.sandbox,
                contextIsolation: preferences?.contextIsolation,
                nodeIntegration: preferences?.nodeIntegration,
                webSecurity: preferences?.webSecurity,
              }
            : null,
          listeners: {
            ready: ipcMain.listenerCount(RTC_SYSTEM_CHANNELS.incomingReady),
            action: ipcMain.listenerCount(RTC_SYSTEM_CHANNELS.incomingAction),
          },
          microphonePermission:
            process.platform === "linux"
              ? "not-applicable"
              : systemPreferences.getMediaAccessStatus("microphone"),
          microphoneDeniedOutsideMain,
          electronVersion: process.versions.electron,
        }),
      )
    } catch (error) {
      response.writeHead(400).end(JSON.stringify({ error: String(error) }))
    }
  })
  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("missing test listener")
    process.stdout.write(`RTC_FIXTURE ${JSON.stringify({ port: address.port })}\n`)
  })
  app.once("before-quit", () => {
    disposeLifecycle()
    server.close()
  })
})
