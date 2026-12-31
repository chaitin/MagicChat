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
import {
  DESKTOP_CHANNELS,
  type NotificationSettings,
  type ThemePreference,
} from "../../shared/desktop"
import type { ReadRoom, ReadScope } from "../../shared/sdk-chat"
import { watchDesktopAvailability } from "../desktop-availability"
import { SystemNotificationAvailability } from "../system-notification-availability"
import { sendToRenderer } from "../renderer-messages"
import { createUnreadAttention, windowsTrayImages } from "../unread-attention"
import { bindReminders, type DesktopSession } from "./reminders"
import { createTrayUnread, type TrayOptions } from "./tray-unread"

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
  trayOptions?: TrayOptions,
) {
  let tray: Tray | undefined,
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
  const windows = !test && process.platform === "win32"
  let images: ReturnType<typeof windowsTrayImages> | undefined
  let attention: ReturnType<typeof createUnreadAttention> | undefined
  let preview: ReturnType<typeof createTrayUnread> | undefined
  let unreadCount = 0,
    tooltipHidden = false
  function tooltip(hidden: boolean) {
    tooltipHidden = hidden
    if (tray && !tray.isDestroyed())
      tray.setToolTip(
        hidden ? "" : unreadCount > 0 ? title + " · " + unreadCount + " 条未读" : title,
      )
  }
  const badge = (count: number) => {
    unreadCount = blocked || closed ? 0 : count
    if (!tooltipHidden) tooltip(false)
    if (!test && process.platform === "darwin") app.setBadgeCount(count)
    if (preview) preview.unread(unreadCount)
    else attention?.setUnread(unreadCount > 0)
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
      if (windows) images = windowsTrayImages(icon, nativeImage)
      tray = new Tray(images?.normal ?? icon)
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
  const focused = () => {
    const w = main()
    return !!w && !w.isDestroyed() && w.isVisible() && w.isFocused() && !w.isMinimized()
  }
  if (windows) {
    attention = createUnreadAttention({
      blink: !!tray,
      showDimmed(dimmed) {
        if (images && tray && !tray.isDestroyed())
          tray.setImage(dimmed ? images.dimmed : images.normal)
      },
      setTaskbarAttention(enabled) {
        const win = main()
        if (win && !win.isDestroyed()) win.flashFrame(enabled)
      },
    })
    if (tray && primary && trayOptions) {
      preview = createTrayUnread(tray, trayOptions, {
        tooltip,
        flash: (enabled) => attention?.setUnread(enabled && !blocked && !closed),
        open(targetId, conversationId) {
          if (
            closed ||
            blocked ||
            !account?.current() ||
            account.signal.aborted ||
            account.targetId !== targetId
          )
            return
          show()
          // 沿用主窗口的会话跳转，不定位某条消息，只有进入会话才会标读。
          sendToRenderer(main()?.webContents, DESKTOP_CHANNELS.openMessageNotification, {
            targetId,
            conversationId,
            messageId: "",
          })
        },
      })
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
  let blurredAt: number | undefined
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
      blurredAt = undefined
      network(true)
    }
  }
  powerMonitor.on("suspend", suspend)
  powerMonitor.on("resume", resume)
  return {
    bind(active: DesktopSession) {
      blurredAt = undefined
      notices?.stop()
      preview?.reset()
      // 桌面宿主先于主窗口创建，绑定账号时才读取初始焦点。
      attention?.setWindowFocused(focused())
      account = active
      const current = bindReminders(active, {
        settings: () => settings,
        focused,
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
            preview?.reset()
            account = undefined
            notices = undefined
          }
        },
        { once: true },
      )
      if (blocked) current.availability(true)
      if (suspended) network(false)
    },
    rooms(scope: ReadScope, rows: ReadRoom[]) {
      if (
        preview &&
        account?.current() &&
        !account.signal.aborted &&
        account.targetId === scope.targetId
      )
        preview.rooms(scope, rows)
    },
    clearView: (scope?: ReadScope) => preview?.clear(scope),
    theme: (value: ThemePreference) => preview?.theme(value),
    settings(next: NotificationSettings) {
      settings = next
      notices?.clear()
    },
    focus() {
      // 选择会话也会调用此入口，不能把后台切换会话当成主窗口聚焦。
      attention?.setWindowFocused(focused())
      notices?.focus()
      if (!focused() || suspended || blurredAt === undefined) return
      const away = Date.now() - blurredAt
      blurredAt = undefined
      const active = account
      if (away >= 25000 && active?.current() && !active.signal.aborted) active.resumeMessages?.()
    },
    blur() {
      blurredAt ??= Date.now()
      attention?.setWindowFocused(false)
    },
    blocked: () => blocked,
    status: () => ({ tray: !!tray && !tray.isDestroyed(), blocked, suspended }),
    close() {
      closed = true
      stopAvailability()
      powerMonitor.off("suspend", suspend)
      powerMonitor.off("resume", resume)
      app.off("activate", show)
      notices?.stop()
      preview?.close()
      attention?.close()
      tray?.destroy()
      tray = undefined
    },
  }
}
