import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { readFileSync, readdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import electron from "electron"
import { readFixture } from "./read-fixture.mjs"
import { verifyBeforeFallback } from "./preflight.mjs"
import { focusMain } from "./isolated.mjs"
const { _electron } = createRequire(new URL("../../../sdk/package.json", import.meta.url))(
  "playwright-core",
)
const root = process.argv[2]
const primary = process.argv.includes("--primary")
const messaging = primary || process.argv.includes("--messaging")
const index = process.argv.indexOf("--executable")
const packaged = index >= 0
const executablePath = packaged ? process.argv[index + 1] : electron
const users = ["甲", "乙", "丙"].map((name, i) => ({
  name,
  email: "test" + i + "@example.test",
  id: randomUUID(),
}))
const access = new Map(),
  password = randomUUID(),
  otp = "12345678"
const expires = (seconds) => new Date(Date.now() + seconds * 1000).toISOString()
function issue(user) {
  const token = randomUUID()
  access.set(token, user)
  return {
    token,
    refresh_token: randomUUID(),
    expires_at: expires(3600),
    refresh_expires_at: expires(86400),
    refresh_absolute_expires_at: expires(172800),
  }
}
const calls = []
let failDirectorySync = false
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1")
  const path = url.pathname.replace("/api/client", "")
  calls.push(path)
  if (failDirectorySync && path === "/v2/sync/contacts") {
    res.writeHead(503, { "Content-Type": "application/json" })
    return res.end(JSON.stringify({ success: false, error: { code: "network" } }))
  }
  if (messaging && path === "/assets/test-sticker.webp") {
    assert.equal(req.headers.authorization, undefined)
    res.setHeader("Content-Type", "image/webp")
    return res.end(Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64"))
  }
  if (chat.office?.binary(req, res, path) || chat.media?.binary(req, res, path)) return
  if (chat.media && req.headers["content-type"]?.includes("multipart/form-data")) {
    assert.equal(access.get(req.headers.authorization?.slice(7)), users[0])
    const response =
      path === "/me/stickers"
        ? await chat.uploadSticker(req)
        : path === "/temporary-files"
          ? await chat.office.upload(req)
          : await chat.media.upload(req, path)
    res.setHeader("content-type", "application/json")
    if (response.statusCode) {
      res.writeHead(response.statusCode)
      return res.end(JSON.stringify({ success: false, error: { code: response.code } }))
    }
    return res.end(JSON.stringify({ success: true, data: response }))
  }
  let raw = ""
  for await (const chunk of req) raw += chunk
  const body = raw ? JSON.parse(raw) : {}
  const reply = (data) => {
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ success: true, data }))
  }
  if (path === "/info")
    return reply({
      app_name: "即应",
      organization_name: "测试组织",
      password_login_enabled: true,
      email_code_login_enabled: true,
      third_party_providers: [{ key: "local", name: "本地测试授权" }],
    })
  if (path === "/auth/email-code/request")
    return reply({ expires_in_seconds: 600, retry_after_seconds: 30 })
  if (path === "/auth/third-party/local/start") {
    res.writeHead(302, {
      Location: url.searchParams.get("redirect"),
      "Set-Cookie": "user_session=temporary; Path=/; Max-Age=300; HttpOnly",
    })
    return res.end()
  }
  if (path === "/init") return res.end("<html></html>")
  if (path === "/auth/native/exchange" && req.headers.authorization === "Bearer temporary")
    return reply(issue(users[2]))
  if (path === "/auth/login" || path === "/auth/email-code/login") {
    const user = users.find((u) => u.email === body.email)
    if (user && (path === "/auth/login" ? body.password === password : body.code === otp))
      return reply({ user, mobile_session: issue(user) })
  }
  if (path === "/me") {
    const user = access.get(req.headers.authorization?.slice(7))
    if (user === users[0] && req.method === "PATCH" && chat.office)
      return reply(chat.office.saveProfile(body))
    if (user) return reply({ user })
  }
  const response = await chat.handle(req, path, body)
  if (response?.statusCode) {
    res.writeHead(response.statusCode)
    return res.end(JSON.stringify({ success: false, error: { code: response.code } }))
  }
  if (response) return reply(response)
  if (path === "/auth/native/revoke") return reply({})
  res.writeHead(401)
  res.end(JSON.stringify({ success: false, error: { code: "unauthorized" } }))
})
const chat = readFixture(server, users[0], users[1], access, messaging)
server.listen(0, "127.0.0.1")
await once(server, "listening")
const url = "http://127.0.0.1:" + server.address().port
let app, page
async function launch(writing = messaging) {
  const args = ["--sdk-loopback-only", "--disable-gpu", ...(packaged ? [] : [root])]
  if (writing && !primary) args.unshift("--sdk-messaging")
  if (!writing && primary) args.unshift("--sdk-readonly")
  if (process.platform === "linux") args.unshift("--password-store=gnome-libsecret")
  app = await _electron.launch({
    args,
    executablePath,
    chromiumSandbox: true,
    timeout: 20000,
  })
  page = await app.firstWindow({ timeout: 12000 })
  // Playwright 的页面焦点模拟可能掩盖桌面窗口的失焦，键盘交互需要真实前台。
  if (writing && process.platform === "linux") {
    const client = await page.context().newCDPSession(page)
    await client.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  }
  page.setDefaultTimeout(9000)
  page.on("pageerror", (err) => console.error("页面异常", err.name))
  await page.waitForFunction(() => Boolean(window.desktop?.auth.accounts))
  // 连续切换目录包进程时，页面 ready 并不意味着系统已把上一个进程的焦点交给新窗口。
  if (writing) await focusMain(app, page)
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), packaged)
  assert.equal(await page.evaluate(() => !!window.desktop.sdkPrimary), primary)
  assert.deepEqual(
    await page.evaluate(() => [
      !!window.desktop.sdkDesktop,
      typeof window.desktop.checkForUpdates,
      typeof window.desktop.installUpdate,
      typeof window.desktop.downloadUpdate,
      typeof window.desktop.restartToInstallUpdate,
    ]),
    [writing, "undefined", "undefined", "undefined", "undefined"],
  )
  assert.equal(
    await page.evaluate(() =>
      Boolean(window.desktop.accountData.sendTextMessage || window.taskWindow),
    ),
    false,
  )
}
const button = (name) => page.getByRole("button", { name, exact: true })
const visible = (name) => page.getByRole("heading", { name, exact: true }).waitFor()
async function verifyFirstSearch() {
  const syncs = () => calls.filter((path) => path === "/v2/sync/contacts").length
  assert.equal(syncs(), 0, "进入会话不应提前同步整份通讯录")
  await page.keyboard.press(process.platform === "darwin" ? "Meta+f" : "Control+f")
  const dialog = page.getByRole("dialog", { name: "搜索", exact: true })
  const input = dialog.getByPlaceholder("搜索", { exact: true })
  failDirectorySync = true
  try {
    await input.fill("定位验收样本")
    await dialog.getByText(/仅显示本地聊天记录/).waitFor()
    await dialog.getByRole("option").filter({ hasText: "定位验收样本" }).waitFor()
    assert.equal(await dialog.getByText(/账号操作未完成/).count(), 0)
    assert.equal(syncs(), 1)
  } finally {
    failDirectorySync = false
  }
  await input.fill("乙")
  await dialog.getByText("乙", { exact: true }).first().waitFor()
  assert.equal(syncs(), 2)
  await input.fill("只读联调群")
  await dialog.getByRole("option").filter({ hasText: "只读联调群" }).first().waitFor()
  assert.equal(syncs(), 2, "切换关键词时不应重复同步通讯录")
  const cloudCalls = () => calls.filter((path) => path === "/search/messages").length
  const tab = (name) => dialog.getByRole("tab", { name, exact: true })
  const cloud = tab("聊天记录（云端）")
  const hit = dialog.getByRole("option").filter({ hasText: "定位验收样本" })
  await tab("聊天记录").click()
  await input.fill("定位验收样本")
  await hit.waitFor()
  await cloud.focus()
  assert.equal(cloudCalls(), 0, "综合、本地聊天记录和仅聚焦云端标签不能发送搜索词")
  await cloud.click()
  await dialog.getByLabel("搜索云端聊天记录").waitFor()
  await hit.waitFor()
  assert.equal(cloudCalls(), 1, "切到云端时只查询一次当前关键词")
  await tab("聊天记录").click()
  await hit.waitFor()
  assert.equal(cloudCalls(), 1, "切回本地不应再查云端")
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  console.log("通过：仅主动切到聊天记录（云端）时发送搜索词，切回本地不再联网检索")
  console.log("通过：首次综合搜索同步失败仍显示本地消息，恢复后自动加载通讯录，再次检索不拉全量")
}
async function enter() {
  await button("进入 测试服务").click()
  await page.locator("#login-email").waitFor()
}
async function stop() {
  await app.close()
  app = undefined
}
try {
  await launch()
  await page.getByText("演示服务器", { exact: true }).first().waitFor()
  const added = await page.evaluate(
    (url) => window.desktop.auth.saveServer({ name: "测试服务", url }),
    url,
  )
  assert.equal(added.ok, true)
  await page.reload()
  await enter()
  await page.getByRole("tab", { name: "密码登录" }).click()
  await page.locator("#login-email").fill(users[0].email)
  await page.locator("#login-secret").fill(password)
  await button("登录").click()
  await visible("甲")
  const first = await page.evaluate(async () => {
    const r = await window.desktop.auth.restoreLastSession()
    return r.ok ? r.data.connection?.targetId : null
  })
  assert.ok(first)
  const profile = await app.evaluate(({ app }) => app.getPath("userData"))
  assert.ok(
    profile.endsWith(
      primary
        ? "jiying-desktop-sdk"
        : messaging
          ? "jiying-desktop-sdk-messaging"
          : "jiying-desktop-sdk-candidate",
    ),
  )
  assert.equal(await page.evaluate(() => !!window.desktop.writer), messaging)
  assert.equal(await page.evaluate(() => !!window.desktop.sdkMedia), messaging)
  assert.deepEqual(
    await page.evaluate(() => [
      !!window.desktop.sdkOffice,
      !!window.desktop.taskWindows,
      !!window.desktop.accountData.listProjects,
    ]),
    [messaging, messaging, messaging],
  )
  const config = readFileSync(join(profile, "app-config.json"), "utf8")
  assert.ok(!config.includes(password))
  assert.deepEqual(JSON.parse(config).accountSessions, {})
  assert.equal(existsSync(join(profile, "accounts")), false)
  if (messaging) {
    await chat.verifyWriting(page, verifyFirstSearch)
    await chat.office.quitWithPendingWrite(app, page, first)
    app = undefined
  } else await stop()
  if (messaging) {
    const verifyUnchanged = verifyBeforeFallback(root, profile)
    const before = calls.length
    await launch(false)
    await page.getByText("演示服务器", { exact: true }).first().waitFor()
    assert.ok(
      (await app.evaluate(({ app }) => app.getPath("userData"))).endsWith(
        "jiying-desktop-sdk-candidate",
      ),
    )
    assert.equal(
      await page.evaluate(
        () => !!window.desktop.writer || !!window.desktop.sdkMedia || !!window.desktop.sdkOffice,
      ),
      false,
    )
    await stop()
    assert.equal(calls.length, before)
    verifyUnchanged()
    console.log("通过：回退到空白 D2 只读目录，无网络写入，收发库和合成旧库逐字节不变")
  }
  chat.resume()
  await launch()
  await visible("甲")
  assert.equal(calls.filter((p) => p === "/auth/login").length, 1)
  const stale = await page.evaluate((id) => window.desktop.accountData.initialize(id), first)
  assert.equal(stale.error?.code, "stale_target")
  console.log("通过：真实登录页、密码登录、密文表单、关进程重开、旧窗口标识失效")
  // 旧工具弹窗已移除。会话恢复和缓存用例沿用本窗口实际收到的 SDK 作用域。
  let view
  if (messaging) {
    view = await page.evaluateHandle(() => {
      const state = {}
      state.stop = window.desktop.reader.onChanged(({ targetId, viewId }) => {
        state.scope = { targetId, viewId }
      })
      return state
    })
    await chat.verifyResumed(app, page, view)
  } else await chat.verify(page)
  if (messaging) {
    const state = () =>
      page.evaluate(async () => {
        const info = await window.desktop.sdkDesktop.status()
        return info.data
      })
    const emit = (event) =>
      app.evaluate(({ powerMonitor }, value) => {
        powerMonitor.emit(value)
      }, event)
    await button("用户菜单").click()
    await page.getByRole("menuitem", { name: "个人资料" }).waitFor()
    assert.equal(await page.getByRole("menuitem", { name: "账号与桌面设置" }).count(), 0)
    await page.keyboard.press("Escape")
    assert.ok(
      await page.evaluate(async () => {
        const prefs = await window.desktop.getAppSettings()
        return (
          await window.desktop.setNotificationSettings({
            ...prefs.data.notifications,
            soundEnabled: false,
          })
        ).ok
      }),
    )
    await page.waitForFunction(
      async () => !(await window.desktop.getAppSettings()).data.notifications.soundEnabled,
    )
    await emit("lock-screen")
    assert.equal((await state()).blocked, true)
    await emit("suspend")
    assert.equal((await state()).suspended, true)
    await emit("resume")
    assert.equal((await state()).blocked, true)
    await emit("unlock-screen")
    assert.equal((await state()).blocked, false)
    console.log("通过：通知偏好保存、合成锁屏及休眠事件，唤醒不等于解锁")
  }
  const taskWindows = await chat.office?.verify(app, page)
  const activePreview = await chat.media?.verify(app, page, root, view)
  if (view) {
    await view.evaluate(({ stop }) => stop())
    await view.dispose()
  }
  const closed = activePreview?.videoPreview.waitForEvent("close", { timeout: 12000 })
  await page.bringToFront()
  if (messaging) {
    assert.ok(
      await page.evaluate(async () => {
        const session = await window.desktop.auth.restoreLastSession()
        return (await window.desktop.accountData.leaveRealtime(session.data.connection.targetId)).ok
      }),
    )
    await page.reload()
  } else await button("添加账号").click()
  await enter()
  if (taskWindows) {
    assert.ok(taskWindows.every((w) => w.isClosed()))
    console.log("通过：切换账号时撤销任务和项目窗口")
  }
  if (activePreview) {
    await closed
    assert.ok(
      await page.evaluate(async (src) => {
        try {
          return (await fetch(src)).status === 404
        } catch {
          return true
        }
      }, activePreview.src),
    )
    console.log("通过：离开账号时独立视频窗被销毁，先前的媒体地址失效")
  }
  assert.equal(
    await page
      .locator("#login-secret")
      .evaluate((input, expected) => input.value === expected, password),
    true,
  )
  await page.getByRole("tab", { name: "验证码登录" }).click()
  await page.locator("#login-email").fill(users[1].email)
  await button("获取验证码").click()
  await page.locator("#login-secret").fill(otp)
  await button("登录").click()
  await visible("乙")
  if (messaging) {
    assert.ok(
      await page.evaluate(async () => {
        const accounts = window.desktop.auth.accounts
        const session = await window.desktop.auth.restoreLastSession()
        const next = (await accounts.list()).data.find(
          (item) => !item.current && item.name === "回环昵称",
        )
        return (
          await accounts.switchTo({ targetId: session.data.connection.targetId, key: next.key })
        ).ok
      }),
    )
    await page.reload()
  } else await page.getByRole("button", { name: /甲.*测试服务/ }).click()
  await visible(messaging ? "回环昵称" : "甲")
  if (messaging) {
    await button("用户菜单").click()
    await page.getByRole("menuitem", { name: "退出登录" }).click()
  }
  await button("退出登录").click()
  await page.getByRole("button", { name: /乙.*测试服务/ }).waitFor()
  assert.equal(calls.filter((p) => p === "/auth/native/revoke").length, 1)
  await stop()
  await launch()
  await button("进入 测试服务").waitFor()
  assert.equal(await page.getByRole("heading", { name: "乙", exact: true }).count(), 0)
  console.log("通过：记住密码、邮箱验证码、双账号切换、退出后不自动恢复其他账号")
  await enter()
  await button("使用 本地测试授权 登录").click()
  await visible("丙")
  assert.equal(calls.filter((p) => p === "/auth/native/exchange").length, 1)
  assert.equal(
    readdirSync(join(profile, "sdk/sessions")).filter((f) => f.endsWith(".session")).length,
    2,
  )
  console.log("通过：独立第三方登录窗口、临时 Cookie 回调、SDK 仅兑换一次")
  await stop()
  chat.finish(calls)
  if (packaged) console.log("通过：独立目录包使用 ASAR 和随包 SDK 运行，未暴露正式更新渠道")
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      "候选验收状态",
      await app
        .evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((w) => ({
            active: w.isFocused(),
            visible: w.isVisible(),
          })),
        )
        .catch(() => null),
      await page
        .evaluate(() => ({
          windows: document.querySelectorAll("aside button").length,
          focused: document.hasFocus(),
          unread: document.querySelector("section header")?.dataset.unread,
          tail: document.querySelector("[data-latest-confirmed]")?.getBoundingClientRect().toJSON(),
          viewport: document
            .querySelector("[data-chat-history] [data-slot=scroll-area-viewport]")
            ?.getBoundingClientRect()
            .toJSON(),
          alerts: [...document.querySelectorAll('[role="alert"]')].map((n) =>
            n.textContent?.slice(0, 60),
          ),
          status: document.querySelector('aside [role="status"]')?.textContent,
          media: [...document.querySelectorAll("[data-media]")].map((n) =>
            n.getAttribute("data-media"),
          ),
        }))
        .catch(() => null),
      "最近请求",
      calls.slice(-10),
    )
  throw error
} finally {
  if (app) await stop()
  chat.close()
  server.closeAllConnections()
  server.close()
}
