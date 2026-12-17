// 由 SDK 的 Go 内存路由夹具启动，两个上下文分别持有 Cookie 和 OPFS。
import assert from "node:assert/strict"
import { createRequire } from "node:module"
const { chromium } = createRequire(
  new URL("../../sdk/package.json", import.meta.url)
)("playwright-core")
const [origin, group] = process.argv.slice(2)
assert.equal(new URL(origin).hostname, "127.0.0.1")
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const errors = []
async function open(name) {
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname)
  })
  await page.goto(origin + "/login")
  await page.getByPlaceholder("输入账号").fill("sdk-" + name + "@example.test")
  await page.getByPlaceholder("请输入密码").fill("test-password")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await page
    .getByRole("button", { name: /联调群/ })
    .first()
    .click()
  await page.waitForURL("**/chat/" + group)
  const input = page.getByPlaceholder("输入消息", { exact: true })
  await input.waitFor()
  assert.ok(
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.includes("/sdk/"))
    )
  )
  return { page, input }
}
try {
  const a = await open("owner"),
    b = await open("peer")
  await a.input.fill("双账号实时联调")
  await a.input.press("Enter")
  await b.page.getByText("双账号实时联调", { exact: true }).first().waitFor()
  await b.page.context().setOffline(true)
  await b.input.fill("重连后投递")
  await b.input.press("Enter")
  await b.page.getByText("重连后投递", { exact: true }).first().waitFor()
  await b.page.context().setOffline(false)
  await a.page.getByText("重连后投递", { exact: true }).first().waitFor()
  await a.page.getByRole("button", { name: "历史附件" }).click()
  await a.page.getByText("暂无历史附件").waitFor()
  await a.page.keyboard.press("Escape")
  await a.page.keyboard.press("Control+f")
  await a.page.getByLabel("搜索所有内容").fill("双账号实时联调")
  await a.page
    .getByRole("option")
    .filter({ hasText: "双账号实时联调" })
    .first()
    .waitFor()
  await a.page.keyboard.press("Escape")
  await a.input.fill("刷新后保留的草稿")
  await a.page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
  // 先完成另一笔 Worker 查询，再删掉测试上下文的列表快照，单独验证 SDK 恢复。
  await a.page.getByRole("button", { name: "历史附件" }).click()
  await a.page.getByText("暂无历史附件").waitFor()
  await a.page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("dianbao:client:conversation-drafts:"))
        localStorage.removeItem(key)
  })
  await a.page.reload()
  await a.page.getByText("重连后投递", { exact: true }).first().waitFor()
  await a.page.waitForFunction(
    () =>
      document.querySelector('[placeholder="输入消息"]')?.value ===
      "刷新后保留的草稿"
  )
  assert.deepEqual(errors, [])
  console.log(
    "通过：真实 Go 路由双账号登录、实时互发、断网恢复、搜索、历史附件和 SDK 草稿恢复。"
  )
} catch (error) {
  for (const context of browser.contexts())
    for (const page of context.pages())
      console.log(
        new URL(page.url()).pathname,
        (await page.locator("body").innerText()).slice(0, 300)
      )
  throw error
} finally {
  await browser.close()
}
