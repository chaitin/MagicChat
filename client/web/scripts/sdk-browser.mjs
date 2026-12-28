// 使用构建后的 Web 页面与真实 SDK Worker；仅 HTTP 和 WS 对端使用隔离数据。
import { createRequire } from "node:module"
import { createServer } from "node:http"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import assert from "node:assert/strict"
const require = createRequire(
  new URL("../../sdk/package.json", import.meta.url)
)
const { chromium } = require("playwright-core"),
  { WebSocketServer } = require("ws")
const uid = () => crypto.randomUUID(),
  id = uid(),
  user = {
    id: uid(),
    email: "test@example.com",
    name: "测试用户",
    status: "active",
    created_at: new Date().toISOString(),
  },
  peer = uid()
const message = (seq, content) => ({
  id: uid(),
  seq,
  conversation_id: id,
  sender: { id: peer, type: "user" },
  body: { type: "text", content },
  created_at: new Date().toISOString(),
})
const rows = Array.from({ length: 95 }, (_, i) =>
  message(i + 1, "浏览器记录" + (i + 1))
)
const reactedMessage = rows.at(-2)
reactedMessage.reaction_version = 1
reactedMessage.reactions = [
  {
    text: "赞",
    count: 1,
    reacted_by_me: false,
    users: [{ id: peer, name: "通讯录成员" }],
  },
]
rows.at(-1).reply_to = {
  id: rows[2].id,
  seq: 3,
  summary: "点击定位",
  sender: { id: peer, type: "user", name: "用户乙" },
}
let signed = false
const appId = uid()
const directoryUsers = [user.id, peer]
const contact = {
  id: peer,
  name: "通讯录成员",
  email: "peer@example.com",
  version: 1,
}
const roles = { owner: [], admin: [], member: [] }
const groupImage = "/avatars/conversations/" + id + "/generated/" + "a".repeat(64) + ".webp"
let imageDownloads = 0
let rosterReads = 0
const profiles = new Map([
  [peer, contact],
  [user.id, { ...user, version: 1 }],
  [
    appId,
    {
      id: appId,
      name: "目录工具",
      version: 1,
      description: "应用详情验证",
      creator_user_id: null,
    },
  ],
  [
    id,
    {
      id,
      name: "集成验收群",
      avatar: groupImage,
      visibility: "private",
      version: 1,
      members: {
        user: { ...roles, owner: [user.id], member: [peer] },
        app: roles,
      },
    },
  ],
])
const state = {
  id,
  type: "group",
  name: "集成验收群",
  last_event_seq: 0,
  last_read_seq: 1,
  history_visible_from_seq: 1,
  can_send: true,
  created_at: rows[0].created_at,
  pinned: false,
  muted: false,
  hidden: false,
}
const root = resolve("dist-sdk"),
  calls = [],
  sockets = [],
  uploads = [],
  posts = []
const builtinSticker = {
  id: "builtin:0002", name: "收到", url: "/assets/stickers/builtin/2.webp",
  thumbnail_url: "/assets/stickers/builtin/thumbnails/2.webp",
}
const stickerDownloads = []
const favorites = new Map()
let stickerRefreshes = 0
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname
  if (path.startsWith("/assets/stickers/")) stickerDownloads.push(path)
  if (path === groupImage) {
    imageDownloads++
    res.setHeader("content-type", "image/webp")
    res.end(await readFile(new URL("../../admin/public/assets/avatars/builtin/01.webp", import.meta.url)))
    return
  }
  if (!path.startsWith("/api/client/")) {
    const file = resolve(root, "." + path)
    if (!file.startsWith(root + sep)) {
      res.writeHead(404).end()
      return
    }
    try {
      const data = await readFile(
        extname(file) ? file : resolve(root, "index.html")
      )
      res.setHeader(
        "content-type",
        {
          ".js": "text/javascript",
          ".mjs": "text/javascript",
          ".wasm": "application/wasm",
          ".css": "text/css",
          ".webp": "image/webp",
        }[extname(file)] ?? "text/html"
      )
      res.end(data)
    } catch {
      res.writeHead(404).end()
    }
    return
  }
  const p = path.slice("/api/client".length)
  calls.push(p)
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks)
  const contentType = req.headers["content-type"] ?? ""
  const multipart = contentType.startsWith("multipart/form-data")
  const body = multipart
    ? Object.fromEntries(
        await new Response(raw, {
          headers: { "Content-Type": contentType },
        }).formData()
      )
    : raw.length
      ? JSON.parse(raw.toString())
      : {}
  let data = {}
  if (p === "/me/stickers") {
    if (req.method === "GET") {
      stickerRefreshes++
      data = { builtin_items: [builtinSticker], items: [...favorites.values()] }
    } else if (multipart) {
      assert.equal(body.file.type, "image/webp")
      assert.ok(body.file.size <= 512 * 1024)
      data = { id: uid(), name: body.name, url: "/assets/not-needed.webp", thumbnail_url: "/assets/stickers/builtin/thumbnails/1.webp" }
      favorites.set(data.id, data)
    } else {
      assert.equal(body.sticker_id, builtinSticker.id)
      favorites.set(builtinSticker.id, builtinSticker)
      data = builtinSticker
    }
  }
  if (req.method === "DELETE" && p.startsWith("/me/stickers/")) {
    favorites.delete(p.split("/").pop())
  }
  if (p === "/v2/sync/groups/" + id + "/projects")
    data = {
      projects: [
        { id: uid(), name: "群关联验收项目", description: "", avatar: "" },
      ],
    }
  if (
    p ===
    "/conversations/" + id + "/messages/" + reactedMessage.id + "/reactions"
  ) {
    reactedMessage.reactions[0].reacted_by_me = body.reacted
    reactedMessage.reactions[0].count = body.reacted ? 2 : 1
    data = {
      conversation_id: id,
      message_id: reactedMessage.id,
      reaction_version: ++reactedMessage.reaction_version,
      reactions: reactedMessage.reactions,
    }
  }
  if (p === "/conversations/" + id + "/topics")
    data = {
      topics: [
        {
          id: uid(),
          type: "topic",
          name: "验收话题",
          can_send: true,
          created_at: rows[0].created_at,
          topic: {
            parent_conversation_id: id,
            parent_conversation_name: state.name,
            parent_conversation_type: "group",
            source_sender: rows[0].sender,
            source_message_id: rows[0].id,
            source_message_seq: 1,
            participating: false,
            archived: false,
          },
        },
      ],
    }
  if (p === "/conversations/groups/" + id + "/name") {
    state.name = body.name
    profiles.get(id).name = body.name
    profiles.get(id).version++
    data = { conversation: { ...state } }
  }
  if (p === "/v2/sync/contacts")
    data = {
      directory_mode: "organization",
      user_ids: directoryUsers,
      joined_group_ids: [id],
      public_group_ids: [],
      app_ids: [appId],
      owned_app_ids: [],
    }
  if (p.startsWith("/v2/resolve/")) {
    const kind = p.split("/").at(-1)
    const basic = kind === "groups" && req.url.includes("include_members=false")
    if (kind === "groups" && !basic) rosterReads++
    data = { [kind]: [], unchanged: [], removed: [], deferred: [] }
    for (const item of body.items) {
      const row = profiles.get(item.id)
      if (!row) data.removed.push(item.id)
      else if (row.version === item.version) data.unchanged.push(item.id)
      else data[kind].push(basic ? { ...row, members: undefined, basic: true, member_count: 2 } : row)
    }
  }
  if (p === "/conversations/" + id + "/messages/files") {
    const file = body.file
    uploads.push({
      key: body.client_message_id,
      name: file.name,
      text: await file.text(),
    })
    if (uploads.length === 1) {
      res
        .writeHead(403, { "content-type": "application/json" })
        .end(JSON.stringify({ success: false, error: { code: "forbidden" } }))
      return
    }
    const m = {
      ...message(rows.length + 1, ""),
      sender: { id: user.id, type: "user" },
      client_message_id: body.client_message_id,
      body: {
        type: "file",
        file_id: uid(),
        name: file.name,
        size_bytes: file.size,
        content_type: file.type,
      },
    }
    rows.push(m)
    data = { message: m }
  }
  if (p === "/info")
    data = {
      authenticated: signed,
      app_name: "MagicChat",
      organization_name: "验收团队",
      password_login_enabled: true,
    }
  if (p === "/auth/login") {
    signed = true
    data = { user }
  }
  if (p === "/me") {
    if (!signed) {
      res.writeHead(401).end()
      return
    }
    data = { user }
  }
  if (p === "/v2/sync/locate")
    data = { conversation_id: id, message_id: body.message_id, seq: 3 }
  if (p.endsWith("/pin")) {
    state.pinned = req.method === "PUT"
    data = { conversation_id: id, pinned: state.pinned }
  }
  if (p.endsWith("/mute")) {
    state.muted = req.method === "PUT"
    data = { conversation_id: id, muted: state.muted }
  }
  if (p === "/v2/sync/state")
    data = {
      conversations: [
        {
          ...state,
          entity: { type: "group", id },
          version: profiles.get(id).version,
          last_message_seq: rows.length,
          last_message: rows.at(-1),
        },
      ],
    }
  if (p === "/v2/sync/messages") {
    const q = body.conversations[0],
      through = q.through_seq ?? rows.length
    const filtered = rows.filter(
      (m) =>
        m.seq > (q.after_seq ?? 0) &&
        m.seq < (q.before_seq ?? Infinity) &&
        m.seq <= through
    )
    const messages =
      q.after_seq != null
        ? filtered.slice(0, q.limit)
        : filtered.slice(-q.limit)
    data = {
      conversations: [
        {
          id,
          messages,
          page: {
            has_more_before: messages[0]?.seq > 1,
            has_more_after: messages.at(-1)?.seq < through,
            through_seq: through,
            next_seq: messages.at(-1)?.seq ?? through,
          },
        },
      ],
    }
  }
  if (p.endsWith("/read")) {
    state.last_read_seq = body.up_to_seq
    data = { conversation_id: id, last_read_seq: state.last_read_seq }
  }
  if (p === "/conversations/" + id + "/messages") {
    posts.push(body.client_message_id)
    if (body.body.content === "失败后重试" && posts.length === 2) {
      res
        .writeHead(403, { "content-type": "application/json" })
        .end(JSON.stringify({ success: false, error: { code: "forbidden" } }))
      return
    }
    const m = {
      ...message(rows.length + 1, ""),
      ...body,
      sender: { id: user.id, type: "user" },
    }
    if (m.body.type === "sticker") m.summary = "[表情] 收到"
    rows.push(m)
    data = { message: m }
  }
  res.setHeader("Content-Type", "application/json")
  res.end(JSON.stringify({ success: true, data }))
})
const wss = new WebSocketServer({ server })
wss.on("connection", (ws, req) => {
  sockets.push(req.url)
  ws.send(
    JSON.stringify({
      v: 2,
      kind: "event",
      stream: "system",
      event: "system.ready",
      payload: {},
    })
  )
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const context = await browser.newContext()
const page = await context.newPage()
// 同时检查主线程发起者和 Worker 自己的资源时间线，不能只靠 URL 推断。
const directRequests = []
const workers = []
page.on("worker", worker => {
  if (worker.url().endsWith("/hosts/web-worker.js")) workers.push(worker)
})
const cdp = await context.newCDPSession(page)
await cdp.send("Network.enable")
cdp.on("Network.requestWillBeSent", ({ request, initiator, type }) => {
  const path = new URL(request.url).pathname
  if (!path.startsWith("/api/client/") || !["Fetch", "XHR"].includes(type))
    return
  const caller = initiator.stack?.callFrames[0]?.url ?? ""
  directRequests.push({ path, method: request.method, caller })
})
await page.addInitScript(() => {
  window.notices = []
  window.Notification = class {
    static permission = "granted"
    constructor(title, options) {
      window.notices.push({ title, ...options, click: () => this.onclick() })
    }
  }
})
page.setDefaultTimeout(6000)
const errors = []
page.on("pageerror", (e) => errors.push(e.message))
try {
  const origin = "http://127.0.0.1:" + server.address().port
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/client/info")),
    page.goto(origin + "/login"),
  ])
  assert.equal(workers.length, 1)
  const resources = () => {
    // 刷新页面会替换 Worker，不能再向首个已关闭的实例查询资源。
    const active = page.workers().filter(worker => worker.url().endsWith("/hosts/web-worker.js"))
    assert.equal(active.length, 1)
    return active[0].evaluate(() => performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname))
  }
  const beforeLogin = await resources()
  assert.ok(!beforeLogin.some(path => path.includes("/sqlite/") || path.endsWith(".wasm")))
  assert.equal(sockets.length, 0)
  await page.getByPlaceholder("输入账号").fill(user.email)
  await page.getByPlaceholder("请输入密码").fill("本地测试")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  const card = page.getByRole("button", { name: /集成验收群/ }).first()
  const thumbnail = card.locator('img[alt="集成验收群"]')
  await thumbnail.waitFor()
  assert.ok(await thumbnail.evaluate(img => img.naturalWidth > 0 && img.src.startsWith("blob:")))
  assert.equal(rosterReads, 0)
  assert.equal(imageDownloads, 1)
  await card.click()
  const input = page.getByPlaceholder("输入消息", { exact: true })
  await input.waitFor()
  assert.equal(imageDownloads, 1)
  console.log("通过：选中群聊前已展示 SDK 缓存头像，未读取成员，进入群聊不重复下载")
  assert.equal(workers.length, 1)
  const afterLogin = await resources()
  for (const path of ["/api/client/info", "/api/client/auth/login", "/api/client/me"]) {
    assert.ok(afterLogin.includes(path), "Worker 中未发现请求：" + path)
  }
  assert.ok(afterLogin.some(path => path.endsWith("/core.wasm")))
  console.log("通过：登录前不加载 SQLite/WASM，同一个 Worker 请求信息、登录、恢复身份并启动聊天")
  await page.getByText("浏览器记录94", { exact: true }).first().waitFor()
  await page.getByLabel("添加表情 赞", { exact: true }).click()
  await page.getByLabel("移除表情 赞", { exact: true }).waitFor()
  await page.getByRole("button", { name: "话题列表" }).click()
  await page.getByText("验收话题", { exact: true }).waitFor()
  await page.keyboard.press("Escape")
  for (const label of ["置顶对话", "消息免打扰"]) {
    await card.click({ button: "right" })
    await page.getByText(label, { exact: true }).last().click()
    await page
      .getByLabel(label === "置顶对话" ? "已置顶" : "消息免打扰")
      .first()
      .waitFor()
  }
  assert.ok(state.pinned && state.muted)
  const viewport = page
    .getByTestId("conversation-panel-history")
    .locator('[data-slot="scroll-area-viewport"]')
  await viewport.evaluate((el) => {
    el.scrollTop = 0
    el.dispatchEvent(new Event("scroll"))
  })
  await page.getByText("浏览器记录65", { exact: true }).first().waitFor()
  await viewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await page.getByLabel("定位被引用的原消息").first().click()
  await page.getByText("浏览器记录3", { exact: true }).first().waitFor()
  await viewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    el.dispatchEvent(new Event("scroll"))
  })
  await page.getByText("浏览器记录38", { exact: true }).first().waitFor()
  await page
    .getByRole("button", { name: /回到最新消息|查看最新消息|条新消息/ })
    .first()
    .click()
  await page.getByText("浏览器记录94", { exact: true }).first().waitFor()
  const incoming = message(rows.length + 1, "实时收到")
  rows.push(incoming)
  for (const ws of wss.clients)
    ws.send(
      JSON.stringify({
        v: 2,
        kind: "event",
        stream: "message",
        event: "message.created",
        conversation_id: id,
        seq: incoming.seq,
        payload: { message: incoming },
      })
    )
  await page.getByText("实时收到", { exact: true }).first().waitFor()
  assert.equal(await page.evaluate(() => window.notices.length), 0)
  await page.context().setOffline(true)
  await input.fill("断网发送")
  await input.press("Enter")
  await page.getByText("断网发送", { exact: true }).first().waitFor()
  assert.equal(posts.length, 0)
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/" + id + "/messages")),
    page.context().setOffline(false),
  ])
  await page.reload()
  await page.getByText("断网发送", { exact: true }).first().waitFor()
  assert.equal(posts.length, 1)
  assert.ok(state.last_read_seq > 1)
  assert.ok(sockets.length && sockets.every((s) => s === "/api/client/v2/ws"))
  assert.deepEqual(errors, [])
  await input.fill("失败后重试")
  await input.press("Enter")
  const retryMessage = page.getByRole("button", { name: "重试发送消息" })
  const failureIcon = retryMessage.locator("svg").first()
  const retryIcon = retryMessage.locator("svg").nth(1)
  await page.mouse.move(0, 0)
  await failureIcon.waitFor()
  assert.equal(await retryIcon.isVisible(), false)
  await retryMessage.focus()
  await retryIcon.waitFor()
  assert.equal(await failureIcon.isVisible(), false)
  await input.focus()
  await failureIcon.waitFor()
  await retryMessage.hover()
  await retryIcon.waitFor()
  assert.equal(await failureIcon.isVisible(), false)
  await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/" + id + "/messages") && r.ok()
    ),
    retryMessage.click(),
  ])
  assert.equal(posts.length, 3)
  assert.equal(posts[1], posts[2])
  assert.ok(posts[1])
  await retryMessage.waitFor({ state: "hidden" })
  await page.context().setOffline(true)
  const name = "sdk-cache.txt",
    content = "离线附件内容"
  await page
    .locator("input[type=file]:not([accept])")
    .first()
    .setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(content),
    })
  const fileDialog = page.getByRole("dialog", { name: "发送文件" })
  const fileName = fileDialog.getByText(name, { exact: true })
  await fileName.waitFor()
  const fileIcon = fileDialog.locator("svg:not(button svg)")
  await fileIcon.waitFor()
  assert.ok((await fileIcon.boundingBox()).x < (await fileName.boundingBox()).x)
  await fileDialog.getByRole("button", { name: "发送", exact: true }).click()
  await page
    .getByText("[文件] " + name, { exact: true })
    .first()
    .waitFor()
  assert.equal(uploads.length, 0)
  await page.context().setOffline(false)
  await retryMessage.click()
  const downloadButton = page.getByLabel("下载 " + name, { exact: true })
  await downloadButton.waitFor()
  assert.equal(uploads.length, 2)
  assert.ok(uploads[0].key)
  assert.deepEqual(uploads[0], { name, text: content, key: uploads[1].key })
  assert.deepEqual(uploads[0], uploads[1])
  await page.context().setOffline(true)
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    downloadButton.click(),
  ])
  assert.equal(await readFile(await download.path(), "utf8"), content)
  await page.context().setOffline(false)
  assert.deepEqual(errors, [])
  console.log("通过：文件离线受理、失败后原键重试、离线下载并核对文件内容")
  const picker = page.getByRole("button", { name: "选择表情", exact: true })
  const tab = (name) => page.getByRole("tab", { name, exact: true })
  async function hoverSticker(button, name) {
    await button.hover()
    const tooltip = page.locator('[data-slot="tooltip-content"]').filter({
      has: page.getByRole("tooltip", { name, exact: true }),
    })
    await tooltip.waitFor()
    assert.equal(await tooltip.locator("img, canvas").count(), 0)
    return tooltip
  }
  await input.fill("发送表情时保留草稿")
  await picker.click()
  await tab("静态表情").waitFor()
  assert.equal(stickerRefreshes, 0)
  await tab("我的收藏").click()
  await tab("动图表情").click()
  const sendSticker = page.getByRole("button", { name: "发送表情：收到" })
  const poster = sendSticker.getByRole("img", { name: "收到" })
  await poster.waitFor()
  await poster.evaluate(img => img.decode())
  assert.equal(await poster.evaluate(img => img.naturalWidth), 128)
  assert.deepEqual(stickerDownloads, [builtinSticker.thumbnail_url])
  const posterSize = await poster.boundingBox()
  await sendSticker.hover()
  const animation = sendSticker.locator('[data-playing="true"] img')
  await animation.waitFor()
  // 等过名称提示的 350ms 延迟，确保动图页只播放，不弹出名字。
  await assert.rejects(
    page.getByRole("tooltip", { name: builtinSticker.name, exact: true }).waitFor({ timeout: 500 }),
    { name: "TimeoutError" }
  )
  assert.deepEqual(await animation.boundingBox(), posterSize)
  assert.equal(await poster.isVisible(), false)
  assert.deepEqual(stickerDownloads, [builtinSticker.thumbnail_url, builtinSticker.url])
  await tab("动图表情").hover()
  await animation.waitFor({state:"detached"})
  await poster.waitFor()
  await sendSticker.hover()
  await animation.waitFor()
  assert.equal(stickerDownloads.length, 2)
  console.log("通过：默认只取静态缩略图，悬停原位播放，移开复位，再次悬停命中原图缓存")
  await sendSticker.click()
  await tab("动图表情").waitFor({ state: "hidden" })
  const sentSticker = page.locator('img[data-slot="message-sticker"][alt="收到"]')
  await sentSticker.waitFor()
  assert.equal(await input.inputValue(), "发送表情时保留草稿")
  assert.deepEqual(rows.at(-1).body, { type: "sticker", sticker_id: builtinSticker.id })
  assert.equal(stickerRefreshes, 1)
  await sentSticker.click()
  assert.equal(await page.getByRole("dialog", { name: "收到", exact: true }).count(), 0)
  await sentSticker.click({ button: "right" })
  await page.getByRole("menuitem", { name: "收藏表情", exact: true }).click()
  await page.getByText("已添加到我的收藏",{exact:true}).first().waitFor()
  await picker.click()
  await tab("我的收藏").click()
  await hoverSticker(sendSticker, builtinSticker.name)
  await animation.waitFor()
  const addSticker = page.getByRole("tabpanel", { name: "我的收藏" }).getByRole("button", { name: "添加表情", exact: true })
  const addBox = await addSticker.boundingBox()
  const favoriteBox = await sendSticker.boundingBox()
  assert.ok(addBox.x < favoriteBox.x && addBox.y === favoriteBox.y)
  const addStyle = await addSticker.evaluate((el) => {
    const style = getComputedStyle(el)
    return { border: style.borderTopWidth, background: style.backgroundColor }
  })
  assert.equal(addStyle.border, "0px")
  assert.notEqual(addStyle.background, "rgba(0, 0, 0, 0)")
  assert.equal(await page.getByRole("button", { name: /移除收藏|删除表情/ }).count(), 0)
  const deleteOption = page.getByRole("menuitem", { name: "删除", exact: true })
  const deleteDialog = page.getByRole("alertdialog", { name: "删除收藏表情？" })
  await sendSticker.click({ button: "right" })
  await deleteOption.waitFor()
  await animation.waitFor({ state: "detached" })
  await deleteOption.click()
  await deleteDialog.waitFor()
  assert.equal(favorites.size, 1)
  await deleteDialog.getByRole("button", { name: "取消" }).click()
  await deleteDialog.waitFor({ state: "hidden" })
  await sendSticker.waitFor()
  assert.equal(favorites.size, 1)
  await sendSticker.click({ button: "right" })
  await deleteOption.click()
  await deleteDialog.getByRole("button", { name: "删除", exact: true }).click()
  await deleteDialog.waitFor({ state: "hidden" })
  await sendSticker.waitFor({ state: "hidden" })
  assert.equal(favorites.size, 0)
  assert.ok(await sentSticker.isVisible())
  console.log("通过：收藏表情悬停无删除按钮，右键删除需确认，取消后保留，删除后消息仍可见")
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    addSticker.click(),
  ])
  await chooser.setFiles({ name: "test.png", mimeType: "image/png", buffer: await page.screenshot({clip:{x:1,y:1,width:640,height:320}}) })
  await page.getByLabel("表情名称", {exact:true}).fill("自定义表情")
  const addDialog = page.getByRole("dialog", { name: "添加表情", exact: true })
  await addDialog.getByRole("button", { name: "添加", exact: true }).click()
  await addDialog.waitFor({ state: "hidden" })
  assert.equal(favorites.size, 1)
  // 此时只持有刚上传的原图，断网打开面板不能触发原图下载或直接播放动画。
  const beforeOffline = stickerDownloads.length
  await page.context().setOffline(true)
  await picker.click()
  await tab("我的收藏").click()
  const offlineSticker = page.getByRole("button", { name: "发送表情：自定义表情" })
  await offlineSticker.locator("canvas").waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="发送表情：自定义表情"] canvas')?.width === 128)
  assert.equal(await offlineSticker.locator("img").count(), 0)
  assert.equal(stickerDownloads.length, beforeOffline)
  // 确认面板已收起且重连完成后再打开。
  await input.click()
  await tab("我的收藏").waitFor({state:"hidden"})
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/v2/sync/state") && r.ok()),
    page.context().setOffline(false),
  ])
  await picker.click()
  await tab("我的收藏").click()
  const favorite = page.getByRole("button", { name: "发送表情：自定义表情" })
  await favorite.locator("img").waitFor()
  const favoriteName = await hoverSticker(favorite, "自定义表情")
  await page.mouse.move(0, 0)
  await favoriteName.waitFor({ state: "hidden" })
  console.log("通过：仅在我的收藏中显示表情名称，收藏的内置动图和自定义表情均有提示")
  await page.keyboard.press("Escape")
  await input.fill("")
  console.log("通过：表情列表按需刷新、发送保留草稿、单击不放大、右键收藏、移除、PNG 转 WebP 及复用上传缓存")
  const other = await page.context().newPage()
  await other.goto(origin + "/chat/" + id)
  await other.getByText(/已有聊天窗口/).waitFor({ timeout: 5000 })
  await other.close()
  await page.getByRole("button", { name: "会话设置" }).click()
  await page.getByText("群关联验收项目", { exact: true }).waitFor()
  const projectPath = "/api/client/v2/sync/groups/" + id + "/projects"
  assert.ok(directRequests.some(r => r.method === "GET" && r.path === projectPath))
  assert.ok(!(await resources()).includes(projectPath), "聊天 Worker 不应加载群关联项目")
  await page.getByRole("button", { name: "修改群聊名称" }).click()
  await page.getByLabel("群聊名称", { exact: true }).fill("同步后的验收群")
  await page.getByRole("button", { name: "保存群聊名称" }).click()
  await page.getByText("群聊名称已保存").waitFor()
  await page.keyboard.press("Escape")
  await page
    .getByRole("button", { name: /同步后的验收群/ })
    .first()
    .waitFor()
  assert.equal(calls.filter((p) => p.endsWith("/name")).length, 1)
  assert.equal(calls.filter((p) => p.endsWith("/reactions")).length, 1)
  console.log(
    "通过：表情回应更新、话题列表、群主权限和改名同步，写操作只提交一次"
  )
  const directoryRequests = () =>
    calls.filter((p) => p === "/v2/sync/contacts").length
  assert.equal(directoryRequests(), 0)
  await page.goto(origin + "/contacts/user/" + peer)
  await page.getByText("通讯录成员", { exact: true }).first().waitFor()
  contact.name = "更新后的成员"
  contact.version++
  for (const ws of wss.clients)
    if (ws.readyState === 1)
      ws.send(
        JSON.stringify({
          v: 2,
          kind: "event",
          stream: "entity",
          event: "user.profile.updated",
          payload: { type: "user", id: peer, version: contact.version },
        })
      )
  const newcomer = uid()
  profiles.set(newcomer, { id: newcomer, name: "新加入的成员", version: 1 })
  function notifyDirectory() {
    for (const ws of wss.clients)
      if (ws.readyState === 1)
        ws.send(
          JSON.stringify({
            v: 2,
            kind: "event",
            stream: "personal_state",
            event: "contact.directory.updated",
            payload: { scope: "users" },
          })
        )
  }
  directoryUsers.push(newcomer)
  notifyDirectory()
  await page.getByRole("tab", { name: "应用" }).click()
  await page.getByText("目录工具", { exact: true }).first().waitFor()
  assert.equal(directoryRequests(), 1)
  await page.locator('nav a[href="/chat"]').click()
  await page.waitForURL("**/chat/" + id)
  await page.locator('nav a[href="/contacts"]').click()
  await page.getByText("新加入的成员", { exact: true }).first().waitFor()
  await page.getByText(contact.name, { exact: true }).first().waitFor()
  assert.equal(directoryRequests(), 2)
  directoryUsers.pop()
  notifyDirectory()
  await page.getByRole("tab", { name: "应用" }).click()
  await page.getByText("目录工具", { exact: true }).first().click()
  await page.getByText("应用详情验证").first().waitFor()
  await page.getByRole("tab", { name: "群组" }).click()
  await page.getByText(state.name, { exact: true }).first().click()
  await page.waitForURL("**/contacts/group/" + id)
  assert.equal(directoryRequests(), 2)
  assert.deepEqual(
    calls.filter((p) =>
      ["/contacts", "/users/resolve", "/entities/resolve"].includes(p)
    ),
    []
  )
  assert.deepEqual(errors, [])
  console.log(
    "通过：聊天及目录通知不拉全表，重新进入通讯录按需更新成员与资料，应用和群详情正常"
  )
  state.muted = false
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/v2/sync/state")),
    page.goto(origin + "/contacts"),
  ])
  await page.getByText(contact.name, { exact: true }).first().waitFor()
  assert.equal(directoryRequests(), 3)
  assert.equal(await page.getByText("新加入的成员", { exact: true }).count(), 0)
  directoryUsers.push(newcomer)
  await page.getByRole("button", { name: "刷新通讯录" }).click()
  await page.getByText("新加入的成员", { exact: true }).first().waitFor()
  assert.equal(directoryRequests(), 4)
  assert.ok(!calls.includes("/contacts") && !calls.includes("/friend-requests"))
  assert.equal(await page.getByRole("button", { name: "新朋友" }).count(), 0)
  assert.deepEqual(errors, [])
  console.log("通过：组织目录不依赖旧接口或申请列表")
  const notice = message(rows.length + 1, "跨页面通知验收")
  rows.push(notice)
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue
    const frame = JSON.stringify({
      v: 2,
      kind: "event",
      stream: "message",
      event: "message.created",
      conversation_id: id,
      seq: notice.seq,
      payload: { message: notice },
    })
    ws.send(frame)
    ws.send(frame)
  }
  await page.waitForFunction(() => window.notices.length > 0, null, {
    timeout: 6000,
  })
  await page.evaluate(() => window.notices[0].click())
  await page.waitForURL("**/chat/" + id)
  await page.getByText("跨页面通知验收", { exact: true }).first().waitFor()
  const notices = await page.evaluate(() =>
    window.notices.map(({ tag, body }) => ({ tag, body }))
  )
  assert.equal(notices.length, 1)
  assert.equal(notices[0].tag, notice.id)
  assert.match(notices[0].body, /跨页面通知验收/)
  assert.deepEqual(errors, [])
  console.log("通过：重复实时帧仅提醒一次，点击通知进入对应会话")
  await page.reload()
  await page.getByText("跨页面通知验收", { exact: true }).first().waitFor()
  await page.context().setOffline(true)
  await page.locator('nav a[href="/contacts"]').click()
  await page.getByText("新加入的成员", { exact: true }).first().waitFor()
  const warning = page.getByText(/通讯录未能完整更新/)
  await warning.waitFor()
  assert.equal(directoryRequests(), 4)
  await page.context().setOffline(false)
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await warning.waitFor({ state: "hidden" })
  await page
    .getByRole("status")
    .filter({ hasText: "正在加载通讯录" })
    .waitFor({ state: "hidden" })
  assert.equal(directoryRequests(), 5)
  assert.equal(await warning.count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    "通过：重新加载聊天后断网首次进入通讯录可读本机名单，联网手动重试成功"
  )
  assert.ok(calls.includes("/auth/login") && calls.includes("/v2/sync/locate"))
  assert.deepEqual(directRequests.filter(r => r.method !== "GET" || r.path !== projectPath), [])
  console.log("通过：主线程仅读取群关联项目，认证与消息请求仍由 Worker 处理")
  console.log(
    "通过：登录、置顶、免打扰、双向翻页、定位、回到最新、实时收信、离线发送、原键重试、已读、刷新和多窗口互斥"
  )
} catch (e) {
  console.error(
    errors.slice(0, 3),
    calls.slice(-15),
    sockets,
    (await page.locator("body").innerText()).slice(0, 420)
  )
  throw e
} finally {
  await browser.close()
  wss.close()
  server.closeAllConnections()
  server.close()
}
