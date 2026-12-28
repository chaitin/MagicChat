import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

// Playwright 激活 WebContents 不等于窗口管理器交还焦点，已读验收同时要求两者。
export async function focusMain(app, page) {
  await page.bringToFront()
  const main = await app.browserWindow(page)
  await main.evaluate(async (win) => {
    // WSLg 在窗口重新映射后可能立即发出 blur。等连续两帧都在前台再进行验收。
    const settle = () =>
      win.webContents.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
      )
    await settle()
    if (win.isFocused() && !win.webContents.isFocused()) win.webContents.focus()
    if (win.isFocused()) return
    win.hide()
    win.show()
    win.focus()
    await new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        win.removeListener("blur", activate)
        win.removeListener("focus", verify)
      }
      const activate = () => {
        win.moveTop()
        win.focus()
      }
      const verify = async () => {
        await settle()
        if (win.isFocused()) {
          done()
          resolve()
        }
      }
      const timer = setTimeout(() => {
        done()
        reject(Error("主窗口未获得系统焦点"))
      }, 8000)
      win.on("focus", verify)
      win.on("blur", activate)
      if (win.isFocused()) void verify()
      else activate()
    })
  })
  await page.waitForFunction(() => document.hasFocus() && !document.hidden)
}

// 只有回环验收在等待已读时才做焦点交接。没有失焦不重试，不模拟业务事件或回执。
export async function expectRead(app, page) {
  const main = await app.browserWindow(page)
  const read = page.locator('header[data-unread="0"]')
  await focusMain(app, page)
  try {
    await read.waitFor({ timeout: 3500 })
  } catch (reason) {
    if (await main.evaluate((win) => win.isFocused())) throw reason
    await focusMain(app, page)
    await read.waitFor()
  }
}
export async function messageAction(page, article, name) {
  await article.locator('[data-slot="context-menu-trigger"]').first().click({ button: "right" })
  await page.getByRole("menuitem", { name, exact: true }).click()
}

export function runIsolated(root, env, args) {
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_NO_ASAR",
    "NODE_PATH",
    "NODE_OPTIONS",
    "GNOME_KEYRING_CONTROL",
    "GNOME_KEYRING_PID",
    "DBUS_SESSION_BUS_ADDRESS",
  ])
    delete env[key]

  if (process.platform === "linux") {
    // 不复用用户的 D-Bus、登录密钥环和 XDG 数据。随机解锁材料仅通过匿名管道传给密钥环。
    for (const key of [
      "HOME",
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_DATA_HOME",
      "XDG_RUNTIME_DIR",
    ]) {
      env[key] = join(root, key)
      mkdirSync(env[key], { mode: 0o700 })
    }
    const setup = [
      '"$1" -p "crypto.randomUUID()" | gnome-keyring-daemon --unlock --components=secrets >/dev/null',
      "gnome-keyring-daemon --start --components=secrets >/dev/null",
      'exec "$@"',
    ].join("\n")
    args.unshift("dbus-run-session", "--", "sh", "-ec", setup, "sdk-probe")
  }
  execFileSync(args[0], args.slice(1), { env, cwd: root, stdio: "inherit", timeout: 260000 })
}
