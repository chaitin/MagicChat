import { app, type BrowserWindow, type WebContents } from "electron"
import type { DesktopRTCSystem } from "./rtc-system"

/** Bind renderer lifetime to system presentation and the power lease. */
export function bindRTCSystemLifecycle(
  system: DesktopRTCSystem,
  mainWindow: () => BrowserWindow | null,
) {
  const subscriptions = new Map<WebContents, () => void>()
  const attach = (contents: WebContents) => {
    if (subscriptions.has(contents)) return
    const gone = () => {
      if (contents === mainWindow()?.webContents) system.clearAll()
    }
    const navigation = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (contents === mainWindow()?.webContents && details.isMainFrame && !details.isSameDocument)
        system.clearAll()
    }
    const detach = () => {
      contents.removeListener("render-process-gone", gone)
      contents.removeListener("did-start-navigation", navigation)
      contents.removeListener("destroyed", detach)
      subscriptions.delete(contents)
    }
    subscriptions.set(contents, detach)
    contents.on("render-process-gone", gone)
    contents.on("did-start-navigation", navigation)
    contents.once("destroyed", detach)
  }
  const created = (_event: Electron.Event, contents: WebContents) => attach(contents)
  app.on("web-contents-created", created)
  const current = mainWindow()
  if (current && !current.isDestroyed()) attach(current.webContents)
  const timer = setInterval(() => system.tick(), 1000)
  return () => {
    clearInterval(timer)
    app.removeListener("web-contents-created", created)
    for (const detach of subscriptions.values()) detach()
    system.clearAll()
  }
}
