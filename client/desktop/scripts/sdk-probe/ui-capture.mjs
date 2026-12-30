import { createRequire } from "node:module"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import electron from "electron"
import assert from "node:assert/strict"
const { _electron } = createRequire(new URL("../../../sdk/package.json", import.meta.url))(
  "playwright-core",
)
const root = process.argv[2]
const launcher = join(root, "visual.cjs")
writeFileSync(
  launcher,
  `const {app,BrowserWindow,session}=require('electron');const path=require('node:path');app.setPath('userData',__dirname);app.whenReady().then(()=>{session.defaultSession.setPermissionRequestHandler((wc,p,reply)=>reply(false));const win=new BrowserWindow({width:1080,height:760,useContentSize:true,frame:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.loadFile(path.join(__dirname,'work','original','out','index.html'))})`,
)
const app = await _electron.launch({
  args: ["--disable-gpu", "--force-device-scale-factor=1", launcher],
  executablePath: electron,
  chromiumSandbox: true,
})
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on("pageerror", (e) => console.log("渲染异常：", e.message))
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(msg.text().slice(0, 210))
  })
  for (const [theme, w, h] of [
    ["light", 1080, 760],
    ["dark", 920, 640],
  ])
    for (const name of ["original", "sdk"]) {
      await app.evaluate(
        ({ BrowserWindow }, [name, theme, w, h, root]) => {
          const win = BrowserWindow.getAllWindows()[0]
          win.setContentSize(w, h)
          return win.loadFile(root + "/work/" + name + "/out/index.html", { hash: theme })
        },
        [name, theme, w, h, root],
      )
      const save = async (kind, element = page, hover = false) => {
        if (!hover) await page.mouse.move(4, 4)
        await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        })
        assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [w, h])
        await element.screenshot({
          path: join(root, name + "-" + theme + "-" + kind + ".png"),
          animations: "disabled",
          caret: "hide",
          scale: "css",
        })
      }
      const button = (name) => page.getByRole("button", { name, exact: true })
      await page
        .getByRole("navigation", { name: "对话列表" })
        .getByText("设计协作组", { exact: true })
        .click()
      await page.locator("article strong").waitFor()
      await page.locator("textarea").waitFor()
      await save("chat")
      const first = page.locator("article").first()
      await first.hover()
      await first.getByRole("button", { name: "更多操作" }).waitFor()
      await save("hover", first, true)
      await first.getByRole("button", { name: "更多操作" }).click()
      await page.getByRole("menuitem", { name: "回复" }).waitFor()
      await save("more")
      await page.keyboard.press("Escape")
      await page.getByRole("menuitem", { name: "回复" }).waitFor({ state: "hidden" })
      await page
        .locator("article")
        .first()
        .locator('[data-slot="context-menu-trigger"]')
        .first()
        .click({ button: "right" })
      await page.getByRole("menuitem", { name: "回复" }).waitFor()
      await save("menu")
      await page.getByRole("menuitem", { name: "回复" }).click()
      await button("取消回复").waitFor()
      await save("reply")
      await button("取消回复").click()
      await page
        .locator("article")
        .first()
        .locator('[data-slot="context-menu-trigger"]')
        .first()
        .click({ button: "right" })
      await page.getByRole("menuitem", { name: "多选" }).click()
      await page.locator("article").last().getByRole("checkbox").click()
      await page.getByText("已选择 2 条消息").waitFor()
      await save("select")
      await button("合并转发").click()
      await page.getByRole("dialog").getByText("林一", { exact: true }).first().waitFor()
      await save("forward")
      await page.keyboard.press("Escape")
      await page.getByRole("dialog").waitFor({ state: "hidden" })
      await button("通讯录").click()
      const list = page.getByLabel("通讯录列表")
      await list.getByRole("button", { name: /演示组织/ }).click()
      await list.getByText("林一", { exact: true }).click()
      await button("发消息").waitFor()
      await save("contacts")
      await button("项目管理").click()
      await page.getByText("客户端体验", { exact: true }).waitFor()
      await save("projects")
      for (const [sample, kinds] of [
        ["cards", ["file", "voice", "bundle"]],
        ["pictures", ["image", "video"]],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, [name, theme, root, sample]) =>
            BrowserWindow.getAllWindows()[0].loadFile(root + "/work/" + name + "/out/index.html", {
              hash: theme,
              query: { sample },
            }),
          [name, theme, root, sample],
        )
        await page
          .getByRole("navigation", { name: "对话列表" })
          .getByText("设计协作组", { exact: true })
          .click()
        await page.locator("textarea").waitFor()
        if (sample === "pictures")
          await button("预览图片")
            .locator("img")
            .evaluate((img) => img.decode())
        for (const [index, kind] of kinds.entries()) {
          const article = page.locator("article").nth(index)
          await article.scrollIntoViewIfNeeded()
          await save(kind, article)
        }
        if (sample === "cards") {
          await page.getByRole("button", { name: /聊天记录.*2 条/ }).click()
          const details = page.getByRole("dialog", { name: "聊天记录" })
          await details.locator("strong").waitFor()
          await save("bundle-detail", details)
        }
      }
    }
  const comparison = await app.evaluate(({ nativeImage }, root) => {
    const result = []
    for (const theme of ["light", "dark"])
      for (const state of [
        "chat",
        "hover",
        "more",
        "menu",
        "reply",
        "select",
        "forward",
        "contacts",
        "projects",
        "image",
        "video",
        "voice",
        "file",
        "bundle",
        "bundle-detail",
      ]) {
        const load = (version) =>
          nativeImage
            .createFromPath(root + "/" + version + "-" + theme + "-" + state + ".png")
            .toBitmap()
        const original = load("original"),
          sdk = load("sdk")
        if (!original.length || original.length !== sdk.length)
          throw Error("对照图尺寸异常：" + state)
        let pixels = 0
        for (let i = 0; i < original.length; i += 4)
          if (original.readUInt32LE(i) !== sdk.readUInt32LE(i)) pixels++
        result.push({ theme, state, pixels })
      }
    return result
  }, root)
  console.table(comparison)
  assert.ok(
    comparison.every((row) => row.pixels === 0),
    "原版和 SDK 版的截图存在差异，请核对样本",
  )
  console.log("已完成原版和 SDK 版的浅色及深色对照")
} catch (e) {
  if (page) await page.screenshot({ path: join(root, "failure.png") }).catch(() => {})
  throw e
} finally {
  await app.close()
}
