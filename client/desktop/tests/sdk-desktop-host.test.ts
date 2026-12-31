import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import ts from "typescript"
import { watchDesktopAvailability } from "../src/main/desktop-availability.ts"
import * as unreadAttention from "../src/main/unread-attention.ts"
import { bindReminders, type DesktopSession } from "../src/main/sdk/reminders.ts"
import type { desktopHost } from "../src/main/sdk/desktop-host.ts"
import type { ReadRoom } from "../src/shared/sdk-chat.ts"
import { TRAY_UNREAD, type TrayUnreadState } from "../src/shared/tray-unread.ts"

// 只替换系统边界；不在测试机注册真实托盘、通知或屏保监听器。
const require = createRequire(import.meta.url)
function compile(file: string) {
  const source = readFileSync(new URL("../src/main/sdk/" + file, import.meta.url), "utf8")
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const compiled = compile("desktop-host.ts")
const popupCode = compile("tray-unread.ts")
function popupFixture() {
  const cursor = { x: 601, y: 622 }
  const area = { x: 0, y: 0, width: 800, height: 600 }
  const windows: Panel[] = []
  const idle = () => {}
  class Panel extends EventEmitter {
    visible = false
    destroyed = false
    bounds = { x: 0, y: 0, width: 0, height: 0 }
    state: TrayUnreadState | null = null
    frame = { url: "" }
    avatar!: (event: { senderFrame: Panel["frame"] }, key: string) => Promise<string | null>
    ipc = Object.assign(new EventEmitter(), {
      handle: (channel: string, fn: Panel["avatar"]) => {
        assert.equal(channel, TRAY_UNREAD.avatar)
        this.avatar = fn
      },
    })
    webContents = Object.assign(new EventEmitter(), {
      ipc: this.ipc,
      mainFrame: this.frame,
      setWindowOpenHandler: idle,
    })
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super()
      assert.equal(options.focusable, false)
      assert.equal(options.skipTaskbar, true)
      assert.equal(options.webPreferences?.sandbox, true)
      assert.equal(options.webPreferences?.contextIsolation, true)
      assert.equal(options.webPreferences?.nodeIntegration, false)
      windows.push(this)
    }
    async loadURL(url: string) {
      this.frame.url = url
    }
    removeMenu() {}
    send(channel: string, data?: unknown) {
      this.ipc.emit(channel, { senderFrame: this.frame }, data)
    }
    setBounds(bounds: typeof this.bounds) {
      this.bounds = bounds
    }
    getBounds() {
      return this.bounds
    }
    isVisible() {
      return this.visible
    }
    isDestroyed() {
      return this.destroyed
    }
    showInactive() {
      this.visible = true
    }
    hide() {
      this.visible = false
    }
    destroy() {
      this.destroyed = true
      this.emit("closed")
    }
  }
  const module = {} as typeof import("../src/main/sdk/tray-unread.ts")
  new Function("exports", "require", "__dirname", popupCode)(
    module,
    (name: string) => {
      if (name === "electron")
        return {
          BrowserWindow: Panel,
          screen: {
            getCursorScreenPoint: () => cursor,
            getDisplayMatching: () => ({ workArea: area }),
          },
          session: {
            fromPartition: () => ({
              setPermissionRequestHandler: idle,
              setPermissionCheckHandler: idle,
              on: idle,
            }),
          },
        }
      if (name === "../../shared/tray-unread") return require("../src/shared/tray-unread.ts")
      if (name === "../renderer-messages")
        return {
          sendToRenderer: (wc: unknown, _channel: string, state: TrayUnreadState | null) => {
            windows.find((w) => w.webContents === wc)!.state = state
          },
        }
      return require(name)
    },
    "test",
  )
  return { module, windows, cursor, area }
}
async function mount(
  hasIcon: boolean,
  platform: NodeJS.Platform = "linux",
  primary = false,
  avatar: import("../src/main/sdk/tray-unread.ts").TrayOptions["avatar"] = async () => null,
) {
  const popup = popupFixture()
  const destinations: unknown[] = []
  let tray!: Tray
  const images: number[] = [],
    taskbar: boolean[] = [],
    tips: string[] = [],
    badges: number[] = []
  const app = Object.assign(new EventEmitter(), {
    getAppPath: () => "test",
    quit: () => actions.push("quit"),
    setBadgeCount: (count: number) => badges.push(count),
  })
  const powerMonitor = new EventEmitter(),
    actions: string[] = []
  type MenuItem = { label?: string; click?: () => void }
  let menu: MenuItem[] = []
  class Tray extends EventEmitter {
    constructor() {
      super()
      tray = this
    }
    getBounds() {
      return { x: 590, y: 610, width: 24, height: 24 }
    }
    destroyed = false
    setToolTip(value: string) {
      tips.push(value)
    }
    setImage(image: { alpha: number }) {
      images.push(image.alpha)
    }
    setContextMenu(items: MenuItem[]) {
      menu = items
    }
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
      actions.push("destroy")
    }
  }
  const loaded = {} as { desktopHost: typeof desktopHost }
  new Function("process", "exports", "require", compiled)({ platform }, loaded, (name: string) => {
    if (name === "electron")
      return {
        app,
        powerMonitor,
        Tray,
        nativeImage: {
          createFromPath: () => ({
            isEmpty: () => !hasIcon,
            setTemplateImage: () => {},
            toPNG: () => Buffer.alloc(0),
          }),
          createFromBuffer: () => ({
            alpha: 255,
            getSize: () => ({ width: 1, height: 1 }),
            getScaleFactors: () => [1],
            toBitmap: () => Buffer.from([0, 0, 0, 255]),
          }),
          createEmpty: () => ({
            alpha: 0,
            addRepresentation({ buffer }: { buffer: Buffer }) {
              this.alpha = buffer[3]
            },
          }),
        },
        Menu: { buildFromTemplate: (items: MenuItem[]) => items },
      }
    if (name === "node:child_process")
      return {
        execFile: (
          _cmd: unknown,
          _args: unknown,
          _options: unknown,
          done: (err: null, value: unknown) => void,
        ) => done(null, { stdout: "(<true>,)" }),
      }
    if (name === "../desktop-availability")
      return {
        watchDesktopAvailability: (power: EventEmitter, changed: (v: boolean) => void) =>
          watchDesktopAvailability(power, changed, () => () => {}),
      }
    if (name === "../system-notification-availability")
      return { SystemNotificationAvailability: class {} }
    if (name === "../unread-attention") return unreadAttention
    if (name === "./tray-unread") return popup.module
    if (name === "./reminders") return { bindReminders }
    if (name === "../../shared/desktop")
      return { DESKTOP_CHANNELS: { openMessageNotification: "open" } }
    if (name === "../renderer-messages")
      return {
        sendToRenderer: (_wc: unknown, channel: string, value: unknown) => {
          assert.equal(channel, "open")
          destinations.push(value)
        },
      }
    return require(name)
  })
  const win = {
    focused: false,
    isVisible: () => true,
    isFocused: () => win.focused,
    flashFrame: (enabled: boolean) => taskbar.push(enabled),
    isDestroyed: () => false,
    isMinimized: () => false,
    show: () => actions.push("show"),
    focus: () => actions.push("focus"),
  }
  const host = await loaded.desktopHost(
    () => win as never,
    { soundEnabled: false, desktopEnabled: false, showMessagePreview: false },
    false,
    (blocked) => actions.push(blocked ? "blocked" : "ready"),
    primary,
    { pageURL: "file:///app/index.html", theme: "light", avatar },
  )
  function bind(resumeMessages?: () => void) {
    const controller = new AbortController()
    let update!: (summary: { unmuted: number; total: number }) => void
    const subscribe = () => () => {}
    host.bind({
      targetId: "account",
      resumeMessages,
      signal: controller.signal,
      current: () => !controller.signal.aborted,
      client: {
        subscribe,
        notifications: { subscribe },
        conversations: {
          watchUnreadSummary(fn: typeof update) {
            update = fn
            return () => {}
          },
        },
      },
    } as unknown as DesktopSession)
    return {
      unread: (unmuted: number, total = unmuted) => update({ unmuted, total }),
      logout: () => controller.abort(),
    }
  }
  return {
    host,
    actions,
    powerMonitor,
    menu,
    bind,
    win,
    images,
    taskbar,
    tips,
    badges,
    tray,
    popup,
    destinations,
  }
}
const view = { targetId: "account", viewId: "view" }
function sample(id: string, extra: Partial<ReadRoom> = {}): ReadRoom {
  return {
    id,
    kind: "group",
    title: "会话" + id,
    unread: 2,
    lastSeq: 9,
    muted: false,
    canRead: true,
    avatarKey: "仅主进程持有的头像凭据",
    summary: "不能暴露聊天正文",
    ...extra,
  } as ReadRoom
}

test("仅 Windows 正式入口启用悬停，过滤免打扰、已读与不可见会话，允许跨过图标间隙", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  for (const platform of ["darwin", "linux"] as const) {
    const other = await mount(true, platform, true)
    assert.equal(other.tray.listenerCount("mouse-enter"), 0)
    other.host.close()
  }
  const { host, bind, tray, popup, tips, actions, destinations } = await mount(true, "win32", true)
  t.after(() => host.close())
  const account = bind()
  tray.emit("mouse-enter")
  t.mock.timers.tick(300)
  assert.equal(popup.windows.length, 0)
  account.unread(2)
  host.rooms(view, [
    sample("a"),
    sample("muted", { muted: true }),
    sample("read", { unread: 0 }),
    sample("denied", { canRead: false }),
  ])
  tray.emit("mouse-enter")
  t.mock.timers.tick(199)
  assert.equal(popup.windows.length, 0)
  t.mock.timers.tick(1)
  const win = popup.windows[0]
  win.send(TRAY_UNREAD.ready)
  assert.equal(win.visible, true)
  assert.equal(tips.at(-1), "")
  assert.deepEqual(
    win.state?.rows.map((r) => r.title),
    ["会话a"],
  )
  assert.doesNotMatch(JSON.stringify(win.state), /头像凭据|聊天正文|account/)
  assert.equal(actions.length, 0)
  tray.emit("mouse-leave")
  t.mock.timers.tick(175)
  popup.cursor.y = 560
  t.mock.timers.tick(500)
  assert.ok(win.visible)
  const key = win.state!.rows[0].key
  win.ipc.emit(TRAY_UNREAD.open, { senderFrame: {} }, key)
  win.send(TRAY_UNREAD.open, "a")
  assert.equal(destinations.length, 0)
  win.send(TRAY_UNREAD.open, key)
  assert.deepEqual(actions, ["show", "focus"])
  assert.deepEqual(destinations, [{ targetId: "account", conversationId: "a", messageId: "" }])
  assert.equal(win.visible, false)
  assert.match(tips.at(-1)!, /2 条未读/)
  win.send(TRAY_UNREAD.open, key)
  assert.equal(destinations.length, 1)
})

test("取消闪动不清未读，新消息在未读总数不变时仍能重启；锁屏和退出收回浮窗", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const { host, bind, tray, popup, taskbar, powerMonitor, images, destinations } = await mount(
    true,
    "win32",
    true,
  )
  t.after(() => host.close())
  const account = bind()
  const enter = () => {
    tray.emit("mouse-enter")
    t.mock.timers.tick(200)
  }
  account.unread(2)
  host.rooms(view, [sample("a")])
  enter()
  const win = popup.windows[0]
  win.send(TRAY_UNREAD.ready)
  assert.ok(win.state?.flashing)
  win.send(TRAY_UNREAD.silence)
  assert.equal(taskbar.at(-1), false)
  assert.equal(win.visible, false)
  const count = images.length
  account.unread(2)
  t.mock.timers.tick(1000)
  assert.equal(images.length, count)
  enter()
  assert.equal(popup.windows.length, 1)
  assert.equal(win.state?.flashing, false)
  assert.equal(win.state?.rows[0].count, 2)
  host.rooms(view, [sample("a", { title: "新名称" })])
  assert.equal(taskbar.at(-1), false)
  host.rooms(view, [sample("a", { lastSeq: 10 })])
  assert.equal(taskbar.at(-1), true)
  assert.equal(win.state?.flashing, true)
  const key = win.state!.rows[0].key
  host.rooms(view, [sample("b")])
  win.send(TRAY_UNREAD.open, key)
  assert.equal(destinations.length, 0)
  host.theme("dark")
  assert.equal(win.state?.theme, "dark")
  tray.emit("right-click")
  assert.equal(win.visible, false)
  enter()
  tray.emit("mouse-leave")
  popup.cursor.x = 0
  t.mock.timers.tick(299)
  assert.equal(win.visible, true)
  t.mock.timers.tick(1)
  assert.equal(win.visible, false)
  popup.cursor.x = 601
  enter()
  powerMonitor.emit("lock-screen")
  assert.equal(win.visible, false)
  enter()
  assert.equal(win.visible, false)
  powerMonitor.emit("unlock-screen")
  enter()
  account.unread(0)
  assert.equal(win.visible, false)
  account.logout()
  assert.equal(win.destroyed, true)
  account.unread(2)
  enter()
  assert.equal(popup.windows.length, 1)
})

test("窗口过期或切换账号后旧点击、旧头像均失效，旧视图关闭不能误关新窗口", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  let finish!: (url: string) => void
  const { host, bind, tray, popup, destinations } = await mount(
    true,
    "win32",
    true,
    async (scope, key) => {
      assert.deepEqual(scope, view)
      assert.equal(key, "仅主进程持有的头像凭据")
      return new Promise<string>((resolve) => {
        finish = resolve
      })
    },
  )
  t.after(() => host.close())
  function hover() {
    tray.emit("mouse-enter")
    t.mock.timers.tick(200)
    const win = popup.windows.at(-1)!
    win.send(TRAY_UNREAD.ready)
    return win
  }
  bind().unread(2)
  host.rooms(view, [sample("a")])
  const old = hover()
  const key = old.state!.rows[0].key
  assert.equal(await old.avatar({ senderFrame: old.frame }, "a"), null)
  const pending = old.avatar({ senderFrame: old.frame }, key)
  bind().unread(1)
  assert.equal(old.destroyed, true)
  host.rooms({ ...view, viewId: "new" }, [sample("b")])
  const current = hover()
  host.clearView(view)
  assert.equal(current.visible, true)
  finish("旧头像")
  assert.equal(await pending, null)
  old.send(TRAY_UNREAD.open, key)
  current.send(TRAY_UNREAD.open, key)
  assert.equal(destinations.length, 0)
  host.rooms({ ...view, viewId: "new" }, [])
  assert.equal(current.visible, false)
})

test("悬停窗口按工作区调整方向，支持负坐标、侧边任务栏和最多八行", () => {
  const {
    module: { trayBounds },
  } = popupFixture()
  const area = { x: -1600, y: 40, width: 1600, height: 960 }
  const at = (x: number, y: number, count = 20) =>
    trayBounds({ x, y, width: 20, height: 20 }, area, count)
  assert.deepEqual(at(-25, 1008, 1), { x: -264, y: 904, width: 264, height: 96 })
  assert.deepEqual(at(-25, 1008), { x: -264, y: 624, width: 264, height: 376 })
  assert.equal(at(-640, 5).y, 40)
  assert.equal(at(-1630, 550).x, -1600)
  assert.equal(at(8, 550).x, -264)
  assert.deepEqual(
    trayBounds({ x: 0, y: 0, width: 16, height: 16 }, { x: 0, y: 0, width: 250, height: 220 }, 10),
    { x: 0, y: 0, width: 250, height: 220 },
  )
})

test("Windows 仅非免打扰未读触发托盘明暗交替，主窗口聚焦只停止任务栏闪烁", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const { host, win, bind, images, taskbar, tips } = await mount(true, "win32")
  t.after(() => host.close())
  const account = bind()
  account.unread(0, 5)
  t.mock.timers.tick(500)
  assert.deepEqual(images, [])
  assert.deepEqual(taskbar, [])
  account.unread(2, 7)
  assert.match(tips.at(-1)!, /2 条未读$/)
  assert.deepEqual(taskbar, [true])
  t.mock.timers.tick(499)
  assert.deepEqual(images, [])
  account.unread(3)
  t.mock.timers.tick(1)
  assert.deepEqual(images, [26])
  win.focused = true
  host.focus()
  assert.deepEqual(taskbar, [true, false])
  t.mock.timers.tick(500)
  assert.deepEqual(images, [26, 255])
  win.focused = false
  host.blur()
  host.blur()
  assert.deepEqual(taskbar, [true, false, true])
  t.mock.timers.tick(500)
  account.unread(0, 4)
  t.mock.timers.tick(1000)
  assert.deepEqual(images, [26, 255, 26, 255])
  assert.equal(taskbar.at(-1), false)
  assert.doesNotMatch(tips.at(-1)!, /未读/)
})

test("Windows 锁屏、切换账号、登出和退出均停止旧提醒，解锁按最新未读恢复", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const { host, powerMonitor, bind, images, taskbar } = await mount(true, "win32")
  const first = bind()
  first.unread(1)
  t.mock.timers.tick(500)
  powerMonitor.emit("lock-screen")
  first.unread(3)
  t.mock.timers.tick(1000)
  assert.deepEqual(images, [26, 255])
  assert.equal(taskbar.at(-1), false)
  powerMonitor.emit("unlock-screen")
  t.mock.timers.tick(500)
  assert.equal(images.at(-1), 26)
  const second = bind()
  first.unread(9)
  t.mock.timers.tick(500)
  assert.deepEqual(images, [26, 255, 26, 255])
  second.unread(1)
  second.logout()
  assert.equal(taskbar.at(-1), false)
  const third = bind()
  third.unread(1)
  t.mock.timers.tick(500)
  host.close()
  const count = images.length
  third.unread(5)
  t.mock.timers.tick(1000)
  assert.equal(images.length, count)
  assert.equal(images.at(-1), 255)
  assert.equal(taskbar.at(-1), false)
})

test("Windows 主窗口已聚焦时不闪任务栏，无托盘时失焦仍有任务栏提醒", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const { host, bind, win, images, taskbar } = await mount(false, "win32")
  win.focused = true
  bind().unread(2)
  assert.ok(!taskbar.includes(true))
  win.focused = false
  host.blur()
  host.focus() // 后台切换会话不是窗口聚焦。
  assert.equal(taskbar.at(-1), true)
  t.mock.timers.tick(500)
  assert.deepEqual(images, [])
  host.close()
  assert.equal(taskbar.at(-1), false)
})

test("Linux 和 macOS 不闪烁，保留未读提示与 macOS Dock 角标", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  for (const platform of ["linux", "darwin"] as const) {
    const { host, bind, images, taskbar, badges, tips } = await mount(true, platform)
    bind().unread(2)
    t.mock.timers.tick(500)
    assert.deepEqual(images, [])
    assert.deepEqual(taskbar, [])
    assert.deepEqual(badges, platform === "darwin" ? [0, 2] : [])
    assert.match(tips.at(-1)!, /2 条未读$/)
    host.close()
  }
})

test("Windows 正式版托盘菜单仅保留打开、设置、退出登录和退出", async () => {
  const { host, menu } = await mount(true, "win32", true)
  assert.deepEqual(menu.map((item) => item.label).filter(Boolean), [
    "打开即应",
    "设置",
    "退出登录",
    "退出即应",
  ])
  host.close()
})

test("候选版托盘可打开主窗口和退出，关闭时释放监听", async () => {
  const { host, actions, menu, powerMonitor } = await mount(true)
  assert.ok(host.status().tray)
  menu.find((m) => m.label === "打开候选版")!.click!()
  menu.find((m) => m.label === "退出候选版")!.click!()
  host.close()
  assert.deepEqual(actions, ["show", "focus", "quit", "destroy"])
  assert.equal(powerMonitor.listenerCount("suspend"), 0)
})
test("短时失焦和后台选会话不触发校准，长时间失焦恢复仅检查一次", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 })
  const { host, win, bind } = await mount(false)
  t.after(() => host.close())
  const resume = t.mock.fn()
  const account = bind(resume)
  host.blur()
  t.mock.timers.tick(1000)
  win.focused = true
  host.focus()
  assert.equal(resume.mock.callCount(), 0)
  win.focused = false
  host.blur()
  t.mock.timers.tick(25000)
  host.focus()
  assert.equal(resume.mock.callCount(), 0)
  win.focused = true
  host.focus()
  host.focus()
  assert.equal(resume.mock.callCount(), 1)
  account.logout()
})
test("托盘不可用时，锁屏叠加休眠不会在恢复网络时提前解除限制", async () => {
  const { host, actions, powerMonitor } = await mount(false)
  assert.equal(host.status().tray, false)
  powerMonitor.emit("lock-screen")
  powerMonitor.emit("suspend")
  powerMonitor.emit("resume")
  assert.equal(host.status().blocked, true)
  powerMonitor.emit("unlock-screen")
  assert.deepEqual(actions, ["blocked", "ready"])
  host.close()
})
