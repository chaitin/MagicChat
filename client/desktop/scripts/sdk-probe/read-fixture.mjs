import { randomUUID } from "node:crypto"
import { EventEmitter, once } from "node:events"
import assert from "node:assert/strict"
import { WebSocketServer } from "ws"
import { actionFixture } from "./action-fixture.mjs"
import { mediaFixture } from "./media-fixture.mjs"
import { officeFixture } from "./office-fixture.mjs"
import { messageAction, expectRead, focusMain } from "./isolated.mjs"

// 只给账号甲提供聊天记录；其余账号的空快照用于检查窗口和账号隔离。
export function readFixture(server, first, peer, access, messaging = false) {
  const id = randomUUID()
  const replacement = { id: randomUUID(), name: "临时成员" }
  let groupVersion = 1
  const rows = []
  const sockets = new Set(),
    frames = []
  let denied = false
  function append(content) {
    const seq = rows.length + 1
    const row = {
      id: randomUUID(),
      conversation_id: id,
      seq,
      created_at: new Date(1760000000000 + seq * 1000).toISOString(),
      sender: { type: "user", id: peer.id },
      sender_name: peer.name,
      body: { type: "text", content },
    }
    rows.push(row)
    return row
  }
  for (let seq = 1; seq <= 85; seq++)
    append(seq === 70 ? "定位验收样本" : "聊天记录第" + seq + "条")
  const actions = actionFixture(id, rows, append, first)
  const sticker = { id: "builtin:0002", name: "验收表情", url: "/assets/test-sticker.webp" }
  const library = []
  let muted = false,
    pinned = true,
    hidden = false
  const office = messaging
    ? officeFixture(id, first, peer, (online) => {
        assert.equal(sockets.size, 1)
        for (const socket of sockets)
          push(socket, "ephemeral", "user.presence.updated", { user_id: peer.id, online })
      })
    : undefined
  const events = []
  const media = messaging
    ? mediaFixture(server, id, rows, append, first, (row) => {
        row.revoked_at = new Date().toISOString()
        delete row.body
        const event = { seq: events.length + 1, type: "message.revoked", message_seq: row.seq }
        events.push(event)
        for (const socket of sockets)
          push(socket, "conversation_event", event.type, event, {
            conversation_id: id,
            seq: event.seq,
          })
      })
    : undefined
  if (messaging)
    rows[83].reactions = [
      { text: "赞", count: 1, reacted_by_me: false, users: [{ type: "user", id: peer.id }] },
    ]
  const ws = new WebSocketServer({ server, path: "/api/client/v2/ws" })
  const identity = (req) => access.get(req.headers.authorization?.slice(7))
  function push(socket, stream, event, payload, fields = {}) {
    socket.send(JSON.stringify({ v: 2, kind: "event", stream, event, payload, ...fields }))
  }
  ws.on("connection", (socket, req) => {
    if (identity(req) === first) sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("message", (data) => frames.push(JSON.parse(data.toString()).event ?? "unknown"))
    push(socket, "system", "system.ready", {})
  })
  const posts = [],
    receipts = []
  const readEvents = new EventEmitter()
  let offline = false,
    failedOnce = false
  const delivered = new Map()
  function handleSend(path, body) {
    if (path === "/conversations/" + id + "/read") {
      receipts.push(body.up_to_seq)
      readEvents.emit(String(body.up_to_seq))
      return { conversation_id: id, last_read_seq: body.up_to_seq }
    }
    if (path !== "/conversations/" + id + "/messages") return null
    posts.push(body)
    if (offline) return { statusCode: 503, code: "network" }
    if (body.body.content === "失败验收" && !failedOnce) {
      failedOnce = true
      return { statusCode: 400, code: "invalid_request" }
    }
    const key = body.client_message_id
    if (delivered.has(key)) return { message: delivered.get(key) }
    const message = append("")
    Object.assign(message, body, {
      sender: { id: first.id, type: "user" },
      sender_name: first.name,
    })
    actions.received(message)
    delivered.set(key, message)
    return { message }
  }
  const chatRows = (page) => page.getByRole("list", { name: "聊天记录" })
  async function enterChat(page) {
    await page
      .getByRole("button", { name: /只读联调群/ })
      .first()
      .click()
    const input = page.getByRole("combobox", { name: "输入消息" })
    await input.waitFor()
    return input
  }
  async function verifyWriting(page, verifyFirstSearch) {
    const input = await enterChat(page)
    const feed = chatRows(page)
    await feed.locator("[data-latest-confirmed]").waitFor()
    await expectRead(page)
    const peerImage = feed
      .locator("article")
      .last()
      .getByRole("img", { name: peer.name + "头像" })
      .locator("img")
    await peerImage.evaluate((node) => node.decode())
    assert.match(await peerImage.getAttribute("src"), /^jiying-media:[/][/]sdk[/][a-f0-9-]+$/)
    const autoImage = feed.getByRole("button", { name: "预览图片" }).locator("img").first()
    await autoImage.evaluate((node) => node.decode())
    assert.equal(await feed.getByText(/操作已取消|图片加载失败/).count(), 0)
    console.log("通过：首次进入对话，无需点击，聊天图片和对方头像均加载成功")
    await verifyFirstSearch()
    const viewport = page.locator('[data-chat-history] [data-slot="scroll-area-viewport"]').first()
    const position = () =>
      viewport.evaluate(async (el) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return {
          top: el.scrollTop,
          gap: el.scrollHeight - el.clientHeight - el.scrollTop,
          anchor: getComputedStyle(el).overflowAnchor,
        }
      })
    const initial = await position()
    assert.ok(initial.gap <= 1, "进入会话应贴底")
    assert.equal(initial.anchor, "none", "贴底时浏览器不应自行调整阅读位置")
    const backToLatest = page.getByRole("button", { name: "回到最新消息", exact: true })
    await backToLatest.waitFor({ state: "hidden" })
    await input.fill("多行草稿\n".repeat(8))
    const taller = await position()
    assert.ok(taller.top > initial.top && taller.gap <= 1, "输入框增高后应继续贴底")
    await viewport.evaluate((el) => (el.scrollTop -= 160))
    const scrolled = await position()
    assert.equal(scrolled.anchor, "auto", "上翻阅读时应恢复浏览器锚定")
    await backToLatest.waitFor()
    await input.clear()
    const restored = await position()
    assert.ok(
      restored.gap > 1 && Math.abs(restored.top - scrolled.top) <= 1,
      "上翻后应保留阅读位置",
    )
    await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 2))
    await backToLatest.waitFor({ state: "hidden" })
    await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight))
    assert.equal((await position()).anchor, "none", "重新到底后应恢复贴底跟随")
    await input.fill("首行")
    await input.press("Control+Enter")
    assert.equal(await input.inputValue(), "首行\n")
    await input.clear()
    await input.fill("@")
    const option = (name) => page.getByRole("option", { name, exact: true })
    await option(peer.name).waitFor()
    const memberImage = option(peer.name).locator("img")
    await memberImage.evaluate((node) => node.decode())
    assert.match(await memberImage.getAttribute("src"), /^jiying-media:[/][/]sdk[/][a-f0-9-]+$/)
    function changeMembers() {
      groupVersion++
      for (const socket of sockets)
        push(socket, "entity", "group.profile.updated", {
          type: "group",
          id,
          version: groupVersion,
        })
    }
    changeMembers()
    await option(replacement.name).waitFor()
    assert.equal(await option(peer.name).count(), 0)
    changeMembers()
    await option(peer.name).waitFor()
    await memberImage.evaluate((node) => node.decode())
    assert.equal(await option(replacement.name).count(), 0)
    await input.clear()
    console.log("通过：群名单变化时已打开的 @ 菜单即时替换成员，未保留离群候选")
    await messageAction(
      page,
      feed.getByRole("article").filter({ hasText: "聊天记录第85条" }),
      "回复",
    )
    await page.getByRole("button", { name: "支持 Markdown", exact: true }).click()
    await input.fill("@乙")
    await page.getByRole("option", { name: "乙", exact: true }).click()
    await input.pressSequentially("**hello**")
    await input.press("Enter")
    await feed.locator("strong").getByText("hello", { exact: true }).waitFor()
    await feed.getByText(/@乙/).first().waitFor()
    assert.equal(posts.length, 1)
    assert.equal(posts[0].body.type, "markdown")
    assert.equal(posts[0].body.content, "{(@user/" + peer.id + ")} **hello**")
    assert.equal(posts[0].reply_to_message_id, rows[84].id)
    await input.fill("失败验收")
    await input.press("Enter")
    await page.getByRole("button", { name: "重试发送消息" }).click()
    await feed
      .locator("article:not([data-delivery])")
      .getByText("失败验收", { exact: true })
      .waitFor()
    const retries = posts.filter((p) => p.body.content === "失败验收")
    assert.equal(retries.length, 2)
    assert.equal(retries[0].client_message_id, retries[1].client_message_id)
    assert.equal(retries[0].reply_to_message_id, undefined)
    assert.equal(retries[0].body.type, "text")
    console.log("通过：Markdown、真实成员提及、回复只消费一次、手动重试沿用原消息键")
    offline = true
    await input.fill("重启续发验收")
    await input.press("Enter")
    await feed.locator('article[data-delivery="retrying"]').waitFor()
    await input.fill("下一句尚未发送")
  }
  async function verifyResumed(app, page, view) {
    const input = await enterChat(page)
    const feed = chatRows(page)
    await feed
      .locator("article:not([data-delivery])")
      .getByText("重启续发验收", { exact: true })
      .waitFor({ timeout: 20000 })
    assert.equal(await input.inputValue(), "下一句尚未发送")
    assert.equal(await feed.getByText("重启续发验收", { exact: true }).count(), 1)
    const keys = posts
      .filter((p) => p.body.content === "重启续发验收")
      .map((p) => p.client_message_id)
    assert.ok(keys.length >= 2)
    assert.equal(new Set(keys).size, 1)
    assert.equal(delivered.size, 3)
    await expectRead(page)
    await page
      .locator('[data-chat-history] [data-slot="scroll-area-viewport"]')
      .first()
      .evaluate((el) => {
        el.scrollTop = 0
      })
    const history = feed.getByRole("article").filter({ hasText: "聊天记录第48条" })
    await history.waitFor()
    await input.waitFor()
    assert.equal(await input.inputValue(), "下一句尚未发送")
    assert.equal(await page.getByText(/正在浏览历史/).count(), 0)
    await focusMain(app, page)
    await history.evaluate((node) => node.scrollIntoView({ block: "center" }))
    await history.hover()
    await history.getByRole("button", { name: "添加表情", exact: true }).waitFor()
    await history.getByRole("button", { name: "更多操作" }).click()
    for (const name of ["回复", "转发", "多选", "创建话题"]) {
      await page.getByRole("menuitem", { name, exact: true }).waitFor()
    }
    await page.keyboard.press("Escape")
    await messageAction(page, history, "多选")
    await page.getByText("已选择 1 条消息").waitFor()
    await page.keyboard.press("Escape")
    await page.getByText("已选择 1 条消息").waitFor({ state: "hidden" })
    const row = append("历史页期间新消息")
    assert.equal(sockets.size, 1)
    const read = once(readEvents, String(row.seq), { signal: AbortSignal.timeout(9000) })
    for (const socket of sockets)
      push(
        socket,
        "message",
        "message.created",
        { message: row },
        { conversation_id: id, seq: row.seq },
      )
    // 等待服务端收到这条消息的已读，而不是要求界面先闪出未读角标。
    await read
    await expectRead(page)
    assert.ok(await history.isVisible(), "新消息已读不应跳出历史页")
    await page.getByRole("button", { name: /回到最新/ }).waitFor()
    await messageAction(page, history, "回复")
    await page.getByRole("button", { name: "取消回复" }).waitFor()
    assert.ok(await history.isVisible(), "引用时应留在历史页")
    assert.equal(receipts.at(-1), row.seq)
    await page.getByRole("button", { name: /回到最新/ }).click()
    await feed.getByText("历史页期间新消息", { exact: true }).waitFor()
    await page
      .getByRole("button", { name: "回到最新消息", exact: true })
      .waitFor({ state: "hidden" })
    await page
      .getByText(/聊天记录第48条/)
      .first()
      .waitFor()
    await expectRead(page)
    assert.equal(await input.inputValue(), "下一句尚未发送")
    await page.getByRole("button", { name: "取消回复" }).click()
    console.log("通过：历史页收信自动已读，悬停、右键多选、原位引用和返回最新保留原文及草稿")
    console.log("通过：断网待发跨进程恢复、同键去重、关窗保留后续草稿")
    await page
      .locator('[data-chat-history] [data-slot="scroll-area-viewport"]')
      .first()
      .evaluate((el) => {
        el.scrollTop = 0
      })
    const earlier = feed.getByRole("article").filter({ hasText: "聊天记录第49条" })
    await earlier.waitFor()
    await input.fill("从历史页发送的回复")
    await messageAction(page, earlier, "回复")
    await page.getByRole("button", { name: "取消回复" }).waitFor()
    assert.ok(await earlier.isVisible())
    assert.equal(await input.inputValue(), "从历史页发送的回复")
    await input.press("Enter")
    await feed
      .locator("article:not([data-delivery])")
      .getByText("从历史页发送的回复", { exact: true })
      .waitFor()
    const replies = posts.filter((p) => p.body.content === "从历史页发送的回复")
    assert.equal(replies.length, 1)
    assert.equal(replies[0].reply_to_message_id, rows[48].id)
    await expectRead(page)
    assert.equal(await input.inputValue(), "")
    console.log("通过：在历史页编辑、引用和发送，受理后自动回到最新，消息只提交一次")
    const sentReply = feed.getByRole("article").filter({ hasText: "从历史页发送的回复" })
    await sentReply.getByRole("button", { name: "定位被引用的原消息" }).click()
    // 原消息可能仍在重叠窗口内，原位滚动不应重建整个定位页。
    await earlier.evaluate((row) => {
      const viewport = row.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect()
      const rect = row.getBoundingClientRect()
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) throw Error("未定位到原消息")
    })
    await input.fill("下一句尚未发送")
    assert.ok(await earlier.isVisible(), "编辑时不得离开定位页")
    await page.getByRole("button", { name: /回到最新/ }).click()
    await sentReply.waitFor()
    assert.equal(await input.inputValue(), "下一句尚未发送")
    assert.equal(posts.filter((p) => p.body.content === "从历史页发送的回复").length, 1)
    console.log("通过：从引用定位原消息后仍可编辑，回到最新保留输入，不自动发送")
    await actions.verify(page)
    assert.equal(delivered.size, 6, "每条富消息只入队一次，重新编辑不自动发出")
    await verifyTools(page, view)
  }
  async function verifyTools(page, view) {
    const room = page.getByRole("button", { name: /只读联调群/ }).first()
    const button = (name, area = page) => area.getByRole("button", { name, exact: true })
    const action = async (name) => {
      await room.click({ button: "right" })
      await page.getByRole("menuitem", { name, exact: true }).click()
    }
    await action("取消置顶")
    await page.getByText("已取消置顶", { exact: true }).first().waitFor()
    assert.equal(pinned, false)
    await action("置顶")
    await page.getByText("会话已置顶", { exact: true }).first().waitFor()
    assert.equal(pinned, true)
    await action("消息免打扰")
    await page.getByText("已开启免打扰", { exact: true }).first().waitFor()
    assert.ok(muted)
    await action("取消免打扰")
    await page.getByText("已取消免打扰", { exact: true }).first().waitFor()
    assert.equal(muted, false)
    await action("删除对话")
    await button("删除", page.getByRole("alertdialog")).click()
    await room.waitFor({ state: "hidden" })
    const dialog = page.getByRole("dialog")
    const restored = await view.evaluate(async ({ scope }, conversationId) => {
      const api = window.desktop.chatTools
      const list = await api.hidden(scope)
      if (!list.ok || !list.data.some((r) => r.id === conversationId)) return false
      return (await api.manage({ ...scope, conversationId, action: "restore" })).ok
    }, id)
    assert.ok(restored)
    await room.waitFor()
    assert.equal(hidden, false)
    await room.click()
    await button("附件列表").click()
    await dialog.getByPlaceholder("搜索文件名").fill("中断测试")
    await dialog.getByText("中断测试.bin", { exact: true }).waitFor()
    await dialog.getByText("128.0 KB", { exact: true }).waitFor()
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await button("话题列表").click()
    await dialog.getByPlaceholder("搜索话题标题").fill("话题验收")
    await dialog.getByText("话题验收", { exact: true }).waitFor()
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await button("云端搜索").count(), 0)
    console.log("通过：原侧栏置顶、免打扰、隐藏和恢复，本地附件和话题筛选，聊天头部无云端搜索")
    const draft = page.getByRole("combobox", { name: "输入消息" })
    await draft.fill("表情之后的草稿")
    await button("选择表情").click()
    await dialog.getByRole("tab", { name: "静态表情" }).waitFor()
    const grid = dialog.locator('section[aria-label="所有表情"] button')
    assert.deepEqual(
      await grid.evaluateAll((buttons) => [
        new Set(buttons.map((b) => b.offsetLeft)).size,
        new Set(buttons.map((b) => b.offsetTop)).size,
      ]),
      [10, 8],
    )
    assert.equal(await button("表情", dialog).count(), 0)
    assert.equal(await button("名片", dialog).count(), 0)
    await dialog.getByRole("tab", { name: "动图表情" }).click()
    assert.equal(await button("刷新表情", dialog).count(), 0)
    await button("发送表情 验收表情", dialog).click({ button: "right" })
    await page.getByRole("menuitem", { name: "添加到我的收藏" }).click()
    await dialog.getByRole("tab", { name: "我的收藏" }).click()
    await button("发送表情 验收表情", dialog).waitFor()
    assert.equal(library.length, 1)
    await button("发送表情 验收表情", dialog).click()
    await chatRows(page)
      .locator('article:not([data-delivery]) img[alt="表情"]')
      .first()
      .evaluate((img) => img.decode())
    assert.equal(posts.filter((p) => p.body.type === "sticker").length, 1)
    assert.equal(await draft.inputValue(), "表情之后的草稿")
    await button("选择表情").click()
    await dialog.getByRole("tab", { name: "我的收藏" }).click()
    await button("发送表情 验收表情", dialog).click({ button: "right" })
    await page.getByRole("menuitem", { name: "移出我的收藏" }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click()
    await button("发送表情 验收表情", dialog).waitFor({ state: "hidden" })
    assert.equal(library.length, 0)
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    const sentSticker = chatRows(page)
      .locator('article:not([data-delivery]):has(img[alt="表情"])')
      .first()
    assert.equal(await button("添加表情", sentSticker).count(), 0)
    await button("更多操作", sentSticker).click()
    await page.getByRole("menuitem", { name: "收藏该表情" }).waitFor()
    assert.equal(await page.getByRole("menuitem", { name: "创建话题" }).count(), 0)
    await page.getByRole("menuitem", { name: "收藏该表情" }).click()
    await page.getByText("已添加到我的收藏", { exact: true }).waitFor()
    assert.equal(library.length, 1)
    await button("选择表情").click()
    await dialog.getByRole("tab", { name: "我的收藏" }).click()
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas")
      canvas.width = 1024
      canvas.height = 640
      canvas.getContext("2d").fillRect(0, 0, 500, 500)
      return canvas.toDataURL("image/png").split(",")[1]
    })
    await button("添加表情", dialog).waitFor()
    await dialog.getByLabel("选择表情图片").setInputFiles({
      name: "测试图片.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    })
    const preview = page.getByAltText("表情预览")
    await preview.evaluate((img) => img.decode())
    assert.deepEqual(
      await preview.evaluate((img) => [img.naturalWidth, img.naturalHeight]),
      [512, 320],
    )
    assert.equal(library.length, 1)
    await page.getByLabel("表情名称").fill("上传验收")
    await button("添加", dialog).click()
    await preview.waitFor({ state: "hidden" })
    assert.equal(library.length, 2)
    await button("选择表情").click()
    await dialog.getByRole("tab", { name: "我的收藏" }).click()
    await button("发送表情 上传验收", dialog).waitFor()
    const picker = dialog.getByLabel("选择表情图片")
    assert.equal(await picker.getAttribute("accept"), null, "选择表情图片不应按后缀筛选")
    // 合成的红、蓝两帧，分别停留 70 和 120 毫秒。
    await picker.setInputFiles({
      name: "两帧",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(
        "R0lGODlhBAAEAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAABAAEAAAICQABCBxIsCCAgAAh+QQBDAABACwAAAAABAAEAIEAAP8AAAAAAAAAAAAICQABCBxIsCCAgAA7",
        "base64",
      ),
    })
    await preview.evaluate((img) => img.decode())
    await page.getByLabel("表情名称").fill("动图验收")
    await button("添加", dialog).click()
    await preview.waitFor({ state: "hidden" })
    assert.equal(library.length, 3)
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await draft.inputValue(), "表情之后的草稿")
    console.log("通过：SDK 表情网格、收藏、发送、移除、消息收藏、选图上传及草稿保留")
  }
  function handle(req, path, body) {
    if (messaging && identity(req) === first) {
      const base = "/conversations/" + id
      if (path === "/search/messages") {
        assert.equal(req.method, "GET")
        const keyword = new URL(req.url, "http://127.0.0.1").searchParams.get("keyword")
        const sample = rows[69]
        if (keyword !== sample.body.content) return { items: [] }
        return {
          items: [
            {
              conversation: { id, name: "只读联调群", type: "group", avatar: "" },
              message: { ...sample, summary: keyword },
            },
          ],
        }
      }
      if (path === base + "/pin") {
        pinned = req.method === "PUT"
        return { pinned }
      }
      if (path === base + "/mute") {
        muted = req.method === "PUT"
        return { muted }
      }
      if (path === base && req.method === "DELETE") {
        hidden = true
        return {}
      }
      if (path === base + "/restore") {
        hidden = false
        return {}
      }
      if (path === base + "/attachments") {
        const next = new URL(req.url, "http://127.0.0.1").searchParams.get("cursor")
        if (next) assert.equal(next, "79")
        const row = rows[next ? 77 : 78]
        return {
          attachments: [
            {
              message_id: row.id,
              seq: row.seq,
              file_id: randomUUID(),
              name: next ? "文件第二页" : "文件第一页",
              size_bytes: 24,
              created_at: row.created_at,
            },
          ],
          next_cursor: next ? null : "79",
        }
      }
      if (path === base + "/topics") return { topics: [], next_cursor: null }
      if (path === "/me/stickers" && req.method === "GET")
        return { builtin_items: [sticker], items: library }
      if (path.startsWith("/me/stickers") && req.method === "DELETE") {
        library.length = 0
        return {}
      }
      if (path.startsWith("/me/stickers")) {
        assert.equal(body.sticker_id, sticker.id)
        library.push(sticker)
        return sticker
      }
      if (path === "/stickers/" + sticker.id) return sticker
      if (path.endsWith("/reactions/users"))
        return {
          conversation_id: id,
          message_id: rows[83].id,
          text: "赞",
          users: [peer, first]
            .slice(0, rows[83].reactions[0]?.count ?? 0)
            .map(({ id, name }) => ({ type: "user", id, name })),
        }
      const work = office.handle(req, path, body)
      if (work) return work
      if (path === "/temporary-files/read-urls") return media.urls(body)
      const sent = handleSend(path, body)
      if (sent) return sent
      const action = actions.handle(path, body)
      if (action) return action
      if (path === "/v2/resolve/groups")
        return {
          groups: [
            {
              id,
              version: groupVersion,
              name: "只读联调群",
              avatar: media.avatar,
              visibility: "private",
              members: {
                user: {
                  owner: [first.id],
                  admin: [],
                  member: [groupVersion === 2 ? replacement.id : peer.id],
                },
                app: { owner: [], admin: [], member: [] },
              },
            },
          ],
          unchanged: [],
          removed: [],
          deferred: [],
        }
    }
    if (path === "/v2/sync/state") {
      const state = denied
        ? { id, error: { code: "conversation_unavailable" } }
        : {
            id,
            name: "只读联调群",
            type: "group",
            ...(messaging
              ? { entity: { type: "group", id }, version: groupVersion, avatar: media.avatar }
              : {}),
            history_visible_from_seq: 1,
            last_read_seq: Math.max(82, ...receipts),
            can_send: true,
            last_message_seq: rows.length,
            last_event_seq: events.length,
            hidden,
            pinned,
            muted,
            last_message: rows.at(-1),
          }
      const all = messaging ? [state, ...actions.states(), ...office.states()] : [state]
      const ids = new URL(req.url, "http://127.0.0.1").searchParams.get("ids")?.split(",")
      return {
        conversations: identity(req) === first ? all.filter((r) => !ids || ids.includes(r.id)) : [],
        has_more: false,
      }
    }
    if (path === "/v2/sync/events" && messaging && identity(req) === first) {
      return {
        conversations: body.conversations.map((q) => {
          assert.equal(q.id, id)
          return {
            id,
            events: events.filter((e) => e.seq > q.after_seq),
            next_seq: events.length,
            through_seq: events.length,
          }
        }),
      }
    }
    if (path === "/v2/sync/messages" && identity(req) === first) {
      return {
        conversations: body.conversations.map((q) => {
          const other =
            messaging &&
            [...actions.states(), ...office.states()].find((state) => state.id === q.id)
          if (other)
            return {
              id: q.id,
              messages: other.last_message ? [other.last_message] : [],
              source_message: other.type === "topic" ? actions.source() : undefined,
              page: {
                has_more_before: false,
                through_seq: other.last_message_seq,
                next_seq: other.last_message_seq,
              },
            }
          if (q.id !== id || denied)
            return { id: q.id, error: { code: "conversation_unavailable" } }
          if (q.seqs)
            return {
              id,
              messages: rows.filter((row) => q.seqs.includes(row.seq)),
              page: { has_more_before: false, through_seq: q.through_seq, next_seq: q.through_seq },
            }
          const available = rows.filter(
            (row) =>
              row.seq > (q.after_seq ?? 0) &&
              row.seq < (q.before_seq ?? Infinity) &&
              row.seq <= (q.through_seq ?? Infinity),
          )
          const messages =
            q.after_seq != null ? available.slice(0, q.limit) : available.slice(-q.limit)
          const end = messages.at(-1)?.seq ?? q.through_seq ?? rows.length
          return {
            id,
            messages,
            page: {
              has_more_before: messages.length > 0 && messages[0].seq > 1,
              has_more_after: end < rows.length,
              through_seq: q.through_seq ?? rows.length,
              next_seq: end,
            },
          }
        }),
      }
    }
    if (path === "/v2/sync/locate" && !denied && identity(req) === first) {
      const message = rows.find((m) => m.id === body.message_id)
      if (message) return { ...body, seq: message.seq }
    }
    if (path === "/v2/resolve/users")
      return {
        users: [peer, first, replacement]
          .filter((user) => body.items.some((item) => item.id === user.id && item.version !== 1))
          .map((user) => ({
            ...user,
            version: 1,
            online: user === first,
            ...(user === peer && media ? { avatar: media.senderAvatar } : {}),
          })),
        unchanged: body.items.filter((item) => item.version === 1).map((item) => item.id),
        deferred: [],
        removed: [],
      }
    return null
  }
  function disconnect() {
    assert.equal(sockets.size, 1, "只允许一个活动聊天连接")
    for (const socket of sockets) socket.close()
  }
  async function verify(page) {
    const button = (name) => page.getByRole("button", { name, exact: true })
    const messages = page.getByRole("list", { name: "聊天记录" })
    const search = page.getByRole("searchbox")
    const open = page.getByRole("button", { name: /只读联调群/ }).first()
    await open.click()
    await messages.getByText("聊天记录第85条", { exact: true }).waitFor()
    await page.getByLabel("3 条未读", { exact: true }).waitFor()
    await button("查看更早消息").click()
    await messages.getByText("聊天记录第45条", { exact: true }).waitFor()
    await button("查看较新消息").click()
    await messages.getByText("聊天记录第85条", { exact: true }).waitFor()
    await search.fill("定位验收样本")
    await page
      .getByRole("region", { name: "本地聊天记录" })
      .getByRole("button", { name: /定位验收样本/ })
      .click()
    await messages
      .locator('[data-anchor="true"]')
      .getByText("定位验收样本", { exact: true })
      .waitFor()
    await search.clear()
    await page.getByLabel("3 条未读", { exact: true }).waitFor()
    await button("回到最新").click()
    await messages.getByText("聊天记录第85条", { exact: true }).waitFor()
    const current = append("实时收信验收样本")
    assert.equal(sockets.size, 1)
    for (const socket of sockets)
      push(
        socket,
        "message",
        "message.created",
        { message: current },
        { conversation_id: id, seq: current.seq },
      )
    await messages.getByText("实时收信验收样本").waitFor()
    assert.equal(await messages.getByText("实时收信验收样本").count(), 1)
    disconnect()
    append("断线补拉验收样本")
    await messages.getByText("断线补拉验收样本").waitFor({ timeout: 20000 })
    await page.getByLabel("5 条未读", { exact: true }).waitFor()
    await search.fill("断线补拉")
    await page.getByRole("region", { name: "本地聊天记录" }).getByText("断线补拉验收样本").waitFor()
    denied = true
    disconnect()
    await page.getByText("暂无可见会话", { exact: true }).waitFor({ timeout: 20000 })
    assert.equal(await page.getByText("断线补拉验收样本", { exact: true }).count(), 0)
    assert.equal(
      await page.evaluate(() =>
        Boolean(
          window.desktop.accountData.markConversationRead ||
          window.desktop.accountData.sendTextMessage ||
          window.desktop.reader.send,
        ),
      ),
      false,
    )
    console.log("通过：真实会话、双向翻页、本地定位、WS 收信、重连补拉、撤权清除消息与搜索结果")
  }
  return {
    office,
    media,
    async uploadSticker(req) {
      const form = await new Response(req, {
        headers: { "content-type": req.headers["content-type"] },
      }).formData()
      const file = form.get("file")
      assert.equal(file.type, "image/webp")
      assert.ok(file.size > 0 && file.size <= 512 * 1024)
      if (form.get("name") === "动图验收") {
        const bytes = Buffer.from(await file.arrayBuffer())
        assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8X")
        assert.equal(bytes.readUInt16LE(42), 0)
        let offset = 44
        for (const duration of [70, 120]) {
          assert.equal(bytes.toString("ascii", offset, offset + 4), "ANMF")
          assert.equal(bytes.readUIntLE(offset + 20, 3), duration)
          offset += 8 + bytes.readUInt32LE(offset + 4)
        }
        assert.equal(offset, bytes.length)
      } else assert.equal(form.get("name"), "上传验收")
      const item = { id: randomUUID(), name: form.get("name"), url: sticker.url }
      library.unshift(item)
      return item
    },
    handle,
    verify,
    verifyWriting,
    verifyResumed,
    resume() {
      offline = false
    },
    finish(calls) {
      if (messaging) {
        assert.equal(
          posts.filter((p) => p.body.entity_type === "task").length,
          1,
          "任务卡片只从授权窗口发送一次",
        )
        assert.equal(receipts.at(-1), rows.at(-1).seq)
        assert.equal(
          posts.some((p) => p.body.content === "下一句尚未发送"),
          false,
        )
        console.log("通过：已读水位以服务端最后一条已确认消息为准，未误发后续草稿")
        return
      }
      const allowed = new Set([
        "/info",
        "/auth/login",
        "/auth/email-code/login",
        "/auth/email-code/request",
        "/auth/native/revoke",
        "/auth/native/exchange",
        "/auth/third-party/local/start",
        "/init",
        "/me",
        "/v2/sync/state",
        "/v2/sync/messages",
        "/v2/sync/locate",
        "/v2/resolve/users",
      ])
      assert.deepEqual(
        [...new Set(calls.filter((p) => !allowed.has(p)))],
        [],
        "不允许发送、上报已读或打开未知接口",
      )
      assert.deepEqual(frames, [], "只读窗口不应发出业务 WS 帧")
      console.log("通过：未产生消息发送、已读或其他业务写请求")
    },
    close() {
      for (const s of ws.clients) s.terminate()
      ws.close()
    },
  }
}
