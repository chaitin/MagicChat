import {
  app,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  Tray,
  type BrowserWindow,
} from "electron"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join } from "node:path"
import { DESKTOP_CHANNELS, type NotificationSettings } from "../../shared/desktop"
import { watchDesktopAvailability } from "../desktop-availability"
import { SystemNotificationAvailability } from "../system-notification-availability"
import { sendToRenderer } from "../renderer-messages"
import { bindReminders, type DesktopSession } from "./reminders"

async function hasTrayHost() {
  if (process.platform !== "linux") return true
  try {
    const { stdout } = await promisify(execFile)(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        "org.kde.StatusNotifierWatcher",
        "--object-path",
        "/StatusNotifierWatcher",
        "--method",
        "org.freedesktop.DBus.Properties.Get",
        "org.kde.StatusNotifierWatcher",
        "IsStatusNotifierHostRegistered",
      ],
      { timeout: 1500 },
    )
    return stdout.includes("<true>")
  } catch {
    return false
  }
}
export async function desktopHost(
  main: () => BrowserWindow | null,
  settings: NotificationSettings,
  test: boolean,
  interrupt: (blocked: boolean) => void,
  primary = false,
) {
  let tray: Tray | undefined,
    keep = false,
    closed = false,
    blocked = false,
    suspended = false
  let account: DesktopSession | undefined, notices: ReturnType<typeof bindReminders> | undefined
  const availability = new SystemNotificationAvailability()
  const show = () => {
    const win = main()
    if (!win || win.isDestroyed() || closed) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const title = primary ? "即应" : "即应 · SDK 候选版"
  const badge = (count: number) => {
    if (tray && !tray.isDestroyed())
      tray.setToolTip(count > 0 ? title + " · " + count + " 条未读" : title)
    if (!test && process.platform === "darwin") app.setBadgeCount(count)
  }
  if (!test && (await hasTrayHost())) {
    try {
      const icon = nativeImage.createFromPath(
        join(
          app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"),
          process.platform === "darwin" ? "trayTemplate.png" : "tray-color.png",
        ),
      )
      if (icon.isEmpty()) throw Error("tray_icon")
      if (process.platform === "darwin") icon.setTemplateImage(true)
      tray = new Tray(icon)
      badge(0)
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: primary ? "打开即应" : "打开候选版", click: show },
          ...(primary
            ? [
                {
                  label: "设置",
                  click: () => {
                    show()
                    sendToRenderer(main()?.webContents, DESKTOP_CHANNELS.openSettings)
                  },
                },
                {
                  label: "退出登录",
                  click: () => {
                    show()
                    sendToRenderer(main()?.webContents, DESKTOP_CHANNELS.requestSignOut)
                  },
                },
              ]
            : []),
          {
            label: "关闭主窗时保留在托盘（本次运行）",
            type: "checkbox",
            checked: false,
            click: (item) => {
              keep = item.checked
            },
          },
          { type: "separator" },
          { label: primary ? "退出即应" : "退出候选版", click: () => app.quit() },
        ]),
      )
      if (process.platform !== "darwin") tray.on("click", show)
      tray.on("double-click", show)
    } catch {
      tray?.destroy()
      tray = undefined
    }
  }
  app.on("activate", show)
  const stopAvailability = watchDesktopAvailability(
    powerMonitor,
    (value) => {
      blocked = value
      notices?.availability(value)
      interrupt(value)
    },
    test ? () => () => {} : undefined,
  )
  let transition = Promise.resolve()
  function network(online: boolean) {
    const active = account
    if (!active) return
    transition = transition
      .then(async () => {
        if (!closed && active.current() && !active.signal.aborted)
          await active.client.setOnline(online)
      })
      .catch(() => {
        if (!closed) console.warn("未能确认 SDK 网络状态切换")
      })
  }
  const suspend = () => {
    if (!suspended) {
      suspended = true
      network(false)
    }
  }
  const resume = () => {
    if (suspended) {
      suspended = false
      network(true)
    }
  }
  powerMonitor.on("suspend", suspend)
  powerMonitor.on("resume", resume)
  return {
    bind(active: DesktopSession) {
      notices?.stop()
      account = active
      const current = bindReminders(active, {
        settings: () => settings,
        focused: () => {
          const w = main()
          return !!w && !w.isDestroyed() && w.isVisible() && w.isFocused() && !w.isMinimized()
        },
        available: async () =>
          !test && Notification.isSupported() && (await availability.canShow()),
        badge,
        play() {
          if (!test) sendToRenderer(main()?.webContents, DESKTOP_CHANNELS.playMessageSound)
        },
        open(destination) {
          show()
          sendToRenderer(main()?.webContents, DESKTOP_CHANNELS.openMessageNotification, destination)
        },
        show(body, click, done) {
          const note = new Notification({ title, body, silent: true })
          note.once("click", click)
          note.once("close", done)
          note.once("failed", () => {
            availability.failed()
            done()
          })
          note.show()
          return () => note.close()
        },
      })
      notices = current
      active.signal.addEventListener(
        "abort",
        () => {
          if (account === active) {
            account = undefined
            notices = undefined
          }
        },
        { once: true },
      )
      if (blocked) current.availability(true)
      if (suspended) network(false)
    },
    settings(next: NotificationSettings) {
      settings = next
      notices?.clear()
    },
    focus: () => notices?.focus(),
    blocked: () => blocked,
    status: () => ({ tray: !!tray && !tray.isDestroyed(), keep, blocked, suspended }),
    hide() {
      if (closed || !keep || !tray || tray.isDestroyed()) return false
      main()?.hide()
      return true
    },
    close() {
      closed = true
      stopAvailability()
      powerMonitor.off("suspend", suspend)
      powerMonitor.off("resume", resume)
      app.off("activate", show)
      notices?.stop()
      tray?.destroy()
      tray = undefined
    },
  }
}
