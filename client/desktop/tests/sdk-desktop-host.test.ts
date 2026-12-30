import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import ts from "typescript"
import { watchDesktopAvailability } from "../src/main/desktop-availability.ts"
import type { desktopHost } from "../src/main/sdk/desktop-host.ts"

// 只替换系统边界；不在测试机注册真实托盘、通知或屏保监听器。
const require = createRequire(import.meta.url)
const source = readFileSync(new URL("../src/main/sdk/desktop-host.ts", import.meta.url), "utf8")
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
async function mount(hasIcon: boolean) {
  const app = Object.assign(new EventEmitter(), {
    getAppPath: () => "test",
    setBadgeCount: () => {},
    quit: () => actions.push("quit"),
  })
  const powerMonitor = new EventEmitter(),
    actions: string[] = []
  type MenuItem = { label?: string; click?: (value: { checked: boolean }) => void }
  let menu: MenuItem[] = []
  class Tray extends EventEmitter {
    destroyed = false
    setToolTip() {}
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
  new Function("exports", "require", compiled)(loaded, (name: string) => {
    if (name === "electron")
      return {
        app,
        powerMonitor,
        Tray,
        nativeImage: {
          createFromPath: () => ({ isEmpty: () => !hasIcon, setTemplateImage: () => {} }),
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
    if (
      name === "./reminders" ||
      name === "../../shared/desktop" ||
      name === "../renderer-messages"
    )
      return {}
    return require(name)
  })
  const win = {
    isDestroyed: () => false,
    isMinimized: () => false,
    hide: () => actions.push("hide"),
    show: () => actions.push("show"),
    focus: () => actions.push("focus"),
  }
  const host = await loaded.desktopHost(
    () => win as never,
    { soundEnabled: false, desktopEnabled: false, showMessagePreview: false },
    false,
    (blocked) => actions.push(blocked ? "blocked" : "ready"),
  )
  return { host, actions, powerMonitor, menu }
}
test("托盘默认不拦截关窗，明确勾选才隐藏；重开、退出和销毁均走对应动作", async () => {
  const { host, actions, menu, powerMonitor } = await mount(true)
  assert.equal(host.hide(), false)
  assert.ok(host.status().tray)
  menu.find((m) => m.label?.includes("保留在托盘"))!.click!({ checked: true })
  assert.ok(host.hide())
  menu.find((m) => m.label === "打开候选版")!.click!({ checked: false })
  menu.find((m) => m.label === "退出候选版")!.click!({ checked: false })
  host.close()
  assert.equal(host.hide(), false)
  assert.deepEqual(actions, ["hide", "show", "focus", "quit", "destroy"])
  assert.equal(powerMonitor.listenerCount("suspend"), 0)
})
test("托盘不可用时不隐藏窗口；锁屏叠加休眠不会在恢复网络时提前解除限制", async () => {
  const { host, actions, powerMonitor } = await mount(false)
  assert.equal(host.hide(), false)
  assert.equal(host.status().tray, false)
  powerMonitor.emit("lock-screen")
  powerMonitor.emit("suspend")
  powerMonitor.emit("resume")
  assert.equal(host.status().blocked, true)
  powerMonitor.emit("unlock-screen")
  assert.deepEqual(actions, ["blocked", "ready"])
  host.close()
})
