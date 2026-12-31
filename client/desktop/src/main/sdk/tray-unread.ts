import { randomUUID } from "node:crypto"
import { join } from "node:path"
import {
  BrowserWindow,
  screen,
  session,
  type Tray,
  type Rectangle,
  type Point,
  type IpcMainEvent,
} from "electron"
import {
  TRAY_UNREAD,
  trayLayout,
  type TrayUnreadRow,
  type TrayUnreadState,
} from "../../shared/tray-unread"
import type { ThemePreference } from "../../shared/desktop"
import type { ReadRoom, ReadScope } from "../../shared/sdk-chat"
import { sendToRenderer } from "../renderer-messages"

export type TrayOptions = {
  pageURL: string
  theme: ThemePreference
  avatar(scope: ReadScope, key: string, signal: AbortSignal): Promise<string | null>
}
type Actions = {
  flash(enabled: boolean): void
  open(targetId: string, conversationId: string): void
  tooltip(hidden: boolean): void
}
type Entry = { id: string; lastSeq: number; avatarKey?: string; row: TrayUnreadRow }

function contains(rect: Rectangle, point: Point) {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

// Electron 的图标和屏幕工作区坐标都是 DIP。按图标所在的显示器定位，支持负坐标与侧边任务栏。
export function trayBounds(icon: Rectangle, area: Rectangle, count: number): Rectangle {
  const { width: panel, row, chrome, inset, limit } = trayLayout
  const width = Math.min(area.width, panel + 2 * inset)
  const height = Math.min(area.height, chrome + row * Math.min(count, limit) + 2 * inset)
  const right = area.x + area.width,
    bottom = area.y + area.height
  const cx = icon.x + icon.width / 2,
    cy = icon.y + icon.height / 2
  let x = cx - width / 2,
    y = cy - height / 2
  if (cx < area.x) x = icon.x + icon.width
  else if (cx >= right) x = icon.x - width
  else y = cy >= area.y + area.height / 2 ? icon.y - height : icon.y + icon.height
  return {
    x: Math.round(Math.max(area.x, Math.min(x, right - width))),
    y: Math.round(Math.max(area.y, Math.min(y, bottom - height))),
    width,
    height,
  }
}

export function createTrayUnread(tray: Tray, options: TrayOptions, actions: Actions) {
  const url = new URL(options.pageURL)
  url.hash = "/tray-unread"
  const isolated = session.fromPartition("tray-" + randomUUID(), { cache: false })
  isolated.setPermissionRequestHandler((_wc, _perm, respond) => respond(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on("will-download", (event) => event.preventDefault())
  let win: BrowserWindow | undefined,
    ready = false,
    closed = false
  let scope: ReadScope | undefined,
    entries: Entry[] = []
  let mutedAt: Map<string, number> | undefined
  let count = 0,
    theme = options.theme
  let showing: AbortController | undefined
  let delay: ReturnType<typeof setTimeout> | undefined
  let leave: ReturnType<typeof setTimeout> | undefined
  let anchor: Rectangle | undefined
  let pointerOutside = false

  function hide() {
    clearTimeout(delay)
    clearTimeout(leave)
    delay = leave = undefined
    pointerOutside = false
    if (!showing) return
    showing.abort()
    showing = undefined
    if (win && !win.isDestroyed()) {
      win.hide()
      if (ready) sendToRenderer(win.webContents, TRAY_UNREAD.state, null)
    }
    actions.tooltip(false)
  }
  function disposeWindow() {
    hide()
    const old = win
    win = undefined
    ready = false
    if (old && !old.isDestroyed()) old.destroy()
  }
  function draw() {
    if (!showing || !ready || !win || win.isDestroyed() || !anchor) return
    const display = screen.getDisplayMatching(anchor)
    win.setBounds(trayBounds(anchor, display.workArea, entries.length))
    const state: TrayUnreadState = {
      rows: entries.map(({ row }) => row),
      theme,
      flashing: !mutedAt,
    }
    sendToRenderer(win.webContents, TRAY_UNREAD.state, state)
    if (!win.isVisible()) win.showInactive()
  }
  function create() {
    const panel = new BrowserWindow({
      title: "即应 · 未读消息",
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        preload: join(__dirname, "../preload/index.cjs"),
        additionalArguments: ["--sdk-tray-unread"],
      },
    })
    win = panel
    const contents = panel.webContents
    const valid = (event: Pick<IpcMainEvent, "senderFrame">) =>
      !closed &&
      win === panel &&
      !panel.isDestroyed() &&
      event.senderFrame === contents.mainFrame &&
      event.senderFrame?.url === url.href
    const failed = () => {
      if (win === panel) disposeWindow()
    }
    panel.removeMenu()
    panel.once("closed", failed)
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", (event) => event.preventDefault())
    contents.on("will-attach-webview", (event) => event.preventDefault())
    contents.on("render-process-gone", failed)
    contents.ipc.on(TRAY_UNREAD.ready, (event) => {
      if (!valid(event)) return
      ready = true
      draw()
    })
    contents.ipc.on(TRAY_UNREAD.silence, (event) => {
      if (!valid(event) || !showing || !entries.length) return
      mutedAt = new Map(entries.map((item) => [item.id, item.lastSeq]))
      actions.flash(false)
      hide()
    })
    contents.ipc.on(TRAY_UNREAD.open, (event, key) => {
      if (!valid(event) || !showing || !scope) return
      const item = entries.find((entry) => entry.row.key === key)
      if (!item) return
      hide()
      actions.open(scope.targetId, item.id)
    })
    contents.ipc.handle(TRAY_UNREAD.avatar, async (event, key) => {
      if (!valid(event) || !showing || !scope) return null
      const item = entries.find((entry) => entry.row.key === key)
      if (!item?.avatarKey) return null
      const { signal } = showing
      const image = await options.avatar(scope, item.avatarKey, signal).catch(() => null)
      return !signal.aborted && valid(event) && entries.some((entry) => entry.row.key === key)
        ? image
        : null
    })
    void panel.loadURL(url.href).catch(failed)
  }
  // 不激活窗口，不能依赖 blur 关闭。只在弹窗展开期间检查光标，允许跨过图标和窗口间隙。
  function checkPointer() {
    if (!showing || !anchor) return
    if (win?.isDestroyed()) return disposeWindow()
    const point = screen.getCursorScreenPoint()
    const outside =
      !contains(anchor, point) && !(win?.isVisible() && contains(win.getBounds(), point))
    if (outside && pointerOutside) return hide()
    pointerOutside = outside
    leave = setTimeout(checkPointer, outside ? 300 : 100)
  }
  function enter() {
    if (closed || !count || !entries.length || delay || showing) return
    delay = setTimeout(() => {
      delay = undefined
      if (closed || !count || !entries.length || tray.isDestroyed()) return
      try {
        const cursor = screen.getCursorScreenPoint()
        const bounds = tray.getBounds()
        // 系统折叠区有时拿不到图标边界。
        anchor =
          bounds.width && bounds.height
            ? bounds
            : { x: cursor.x - 12, y: cursor.y - 12, width: 24, height: 24 }
        if (!contains(anchor, cursor)) return
        showing = new AbortController()
        actions.tooltip(true)
        if (!win) create()
        draw()
        leave = setTimeout(checkPointer, 100)
      } catch {
        disposeWindow()
      }
    }, 200)
  }
  function exit() {
    clearTimeout(delay)
    delay = undefined
    if (!showing) return
    clearTimeout(leave)
    pointerOutside = true
    leave = setTimeout(checkPointer, 300)
  }
  tray.on("mouse-enter", enter)
  tray.on("mouse-leave", exit)
  tray.on("click", hide)
  tray.on("double-click", hide)
  tray.on("right-click", hide)

  function clear(view?: ReadScope) {
    if (view && (view.viewId !== scope?.viewId || view.targetId !== scope.targetId)) return
    disposeWindow()
    scope = undefined
    entries = []
  }
  return {
    clear,
    reset() {
      clear()
      count = 0
      mutedAt = undefined
      actions.flash(false)
    },
    unread(next: number) {
      count = next
      if (!count) hide()
      actions.flash(count > 0 && !mutedAt)
    },
    rooms(view: ReadScope, rooms: ReadRoom[]) {
      if (closed) return
      if (scope && (view.targetId !== scope.targetId || view.viewId !== scope.viewId)) clear()
      scope = { targetId: view.targetId, viewId: view.viewId }
      const byId = new Map(rooms.map((room) => [room.id, room]))
      const previous = new Map(entries.map((item) => [item.id, item]))
      entries = rooms
        .filter((r) => r.canRead && !r.muted && r.unread > 0)
        .map((room) => {
          const old = previous.get(room.id)
          const avatarKey =
            room.avatarKey ?? (room.parentId ? byId.get(room.parentId)?.avatarKey : undefined)
          const key = old && old.avatarKey === avatarKey ? old.row.key : randomUUID()
          return {
            id: room.id,
            lastSeq: room.lastSeq,
            avatarKey,
            row: {
              key,
              title: room.title,
              count: room.unread,
              kind: room.kind,
              avatar: !!avatarKey,
            },
          }
        })
      // 用每个会话的末条序号而不是总数判断新消息；其他设备读掉几条不会重新触发。
      const watermark = mutedAt
      if (watermark && entries.some((item) => item.lastSeq > (watermark.get(item.id) ?? -1))) {
        mutedAt = undefined
        actions.flash(count > 0)
      }
      if (!entries.length) hide()
      else draw()
    },
    theme(value: ThemePreference) {
      theme = value
      draw()
    },
    close() {
      closed = true
      clear()
      tray.off("mouse-enter", enter)
      tray.off("mouse-leave", exit)
      tray.off("click", hide)
      tray.off("double-click", hide)
      tray.off("right-click", hide)
    },
  }
}
