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
  await a.page.getByRole("button", { name: "选择表情", exact: true }).click()
  const builtinTab = a.page.getByRole("tab", { name: "动图表情" })
  await builtinTab.hover()
  const tabBox = await builtinTab.boundingBox()
  // 模拟正常按下和松开的间隔，覆盖切换期间网格加载导致标签移位的情况。
  await builtinTab.click({ delay: 100 })
  const stickers = a.page.getByRole("button", { name: /^发送表情：/ })
  await stickers.first().locator("img").waitFor()
  const columns = await stickers.evaluateAll((buttons) => {
    const top = buttons[0].getBoundingClientRect().top
    return buttons.filter((button) => button.getBoundingClientRect().top === top).length
  })
  assert.equal(columns, 6)
  await stickers.last().scrollIntoViewIfNeeded()
  await stickers.last().locator("img").waitFor()
  assert.deepEqual(await builtinTab.boundingBox(), tabBox)
  await stickers.last().click()
  await builtinTab.waitFor({ state: "hidden" })
  const received = b.page.locator('img[data-slot="message-sticker"]').last()
  await received.waitFor()
  assert.ok(await received.evaluate(img => img.src.startsWith("blob:")))
  await received.click({button: "right"})
  await b.page.getByRole("menuitem", { name: "收藏表情", exact: true }).click()
  await b.page.getByText("已添加到我的收藏", {exact: true}).first().waitFor()
  await b.page.getByRole("button", { name: "选择表情", exact: true }).click()
  await b.page.getByRole("tab", { name: "我的收藏" }).click({ delay: 100 })
  await b.page.getByRole("button", {name: /^发送表情：/}).first().locator("img").waitFor()
  await b.page.keyboard.press("Escape")
  console.log("通过：真实 Go 路由获取内置表情、群聊另一账号收到并收藏表情。")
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
  // 等待 SDK 确认后，Web 不应再保留草稿正文。
  await a.page.getByRole("button", { name: "历史附件" }).click()
  await a.page.getByText("暂无历史附件").waitFor()
  await a.page.waitForFunction(() => !Object.keys(localStorage).some(key =>
    key.startsWith("magicchat:client:conversation-drafts:")
  ))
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
