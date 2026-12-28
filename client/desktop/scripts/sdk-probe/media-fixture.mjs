import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { focusMain, messageAction, expectRead } from "./isolated.mjs"

// 所有文件、账号、画布和静音轨道都是合成样本。测试不打开系统对话框、不读屏、不访问系统剪贴板或设备。
export function mediaFixture(server, id, rows, append, first, revoke) {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  )
  const remoteId = randomUUID()
  const objects = new Map([[remoteId, png]])
  const slowId = randomUUID()
  const started = Promise.withResolvers(),
    cancelled = Promise.withResolvers()
  objects.set(slowId, Buffer.alloc(128 * 1024))
  rows[78].body = {
    type: "file",
    name: "中断测试.bin",
    size_bytes: objects.get(slowId).length,
    file_id: slowId,
  }
  const uploads = [],
    requests = []
  let avatarCount = 0
  rows[79].body = { type: "image", file_id: remoteId, caption: "远端图片样本" }
  const bundle = rows[76]
  const entry = (body) => ({
    body,
    sender_name: "合成记录作者",
    sender_type: "user",
    sent_at: bundle.created_at,
    summary: "原始字段不展示",
  })
  bundle.body = {
    type: "forward_bundle",
    item_count: 3,
    items: [
      entry({ type: "markdown", content: "**合并正文**" }),
      entry({ type: "sticker", sticker_id: "builtin:0002" }),
      entry({
        type: "forward_bundle",
        item_count: 1,
        items: [entry({ type: "image", file_id: remoteId, caption: "嵌套图片" })],
      }),
    ],
  }
  const avatar = "/assets/groups/test.png"
  const senderAvatar = "/assets/users/peer.png"
  function binary(req, res, path) {
    const isAvatar = path === avatar || path === senderAvatar
    if (!isAvatar && !path.startsWith("/objects/")) return false
    assert.equal(req.headers.authorization, undefined)
    const data = isAvatar ? png : objects.get(path.split("/").at(-1))
    if (path.endsWith(slowId)) {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": data.length,
      })
      res.write(data.subarray(0, 4096))
      res.once("close", () => cancelled.resolve())
      started.resolve()
      return true
    }
    if (path === avatar) avatarCount++
    else if (!isAvatar) requests.push(path)
    if (!data) {
      res.writeHead(404)
      res.end()
      return true
    }
    res.writeHead(200, { "Content-Type": "image/png", "Content-Length": data.length })
    res.end(data)
    return true
  }
  function urls(body) {
    return {
      urls: body.file_ids.map((file_id) => ({
        file_id,
        size_bytes: objects.get(file_id).length,
        url: "http://127.0.0.1:" + server.address().port + "/objects/" + file_id,
      })),
    }
  }
  async function upload(req, path) {
    const form = await new Response(req, {
      headers: { "content-type": req.headers["content-type"] },
    }).formData()
    const kind = ["image", "video", "file", "voice"].find((k) => form.has(k))
    assert.equal(path, "/conversations/" + id + "/messages/" + kind + "s")
    const blob = form.get(kind),
      key = form.get("client_message_id")
    const bytes = Buffer.from(await blob.arrayBuffer())
    assert.ok(bytes.length > 0 && key)
    const file_id = randomUUID()
    uploads.push({ kind, key, bytes })
    if (kind === "file" && uploads.filter((r) => r.kind === "file").length === 1)
      return { statusCode: 400, code: "invalid_request" }
    objects.set(file_id, bytes)
    const message = append("")
    const body = {
      type: kind,
      file_id,
      name: blob.name,
      size_bytes: bytes.length,
      content_type: blob.type,
    }
    if (kind === "voice") {
      body.duration_ms = Number(form.get("duration_ms"))
      body.transcript = "语音样本"
    }
    if (form.has("caption")) body.caption = form.get("caption")
    if (form.has("reply_to_message_id"))
      message.reply_to_message_id = form.get("reply_to_message_id")
    Object.assign(message, {
      body,
      sender: { id: first.id, type: "user" },
      sender_name: first.name,
      client_message_id: key,
    })
    return { message }
  }
  async function verify(app, page, root, view) {
    const feed = page.getByRole("list", { name: "聊天记录" })
    const text = page.getByRole("combobox", { name: "输入消息" })
    const button = (name, area = page) => area.getByRole("button", { name, exact: true })
    const row = (value) =>
      feed.locator("article:not([data-delivery])").filter({ hasText: value }).first()
    async function clearCache() {
      const result = await view.evaluate(({ scope }) => window.desktop.sdkMedia.clear(scope))
      assert.ok(result.ok)
      return result.data
    }
    const dialog = page.getByRole("dialog")
    const source = join(root, "待发样本.bin"),
      output = join(root, "另存样本.png")
    const original = Buffer.from("原始文件内容")
    writeFileSync(source, original)
    await app.evaluate(
      ({ dialog }, { source, output }) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })
      },
      { source, output },
    )
    const chatRow = page
      .getByRole("navigation", { name: "对话列表" })
      .getByRole("button", { name: /只读联调群/ })
      .first()
    await chatRow.waitFor()
    if ((await chatRow.getAttribute("aria-current")) !== "page") await chatRow.click()
    await text.waitFor()
    await page.waitForFunction(() => document.querySelector("aside img")?.naturalWidth === 1)
    assert.ok(avatarCount >= 1)
    assert.equal(await button("截图到剪贴板").count(), 0)
    const slow = row("中断测试.bin")
    const waitFor = async (promise, what) => {
      let timer
      try {
        await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error(what)), 9000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    await button("下载文件", slow).click()
    await waitFor(started.promise, "未开始下载")
    await button("取消下载", slow).click()
    await waitFor(cancelled.promise, "取消后回环 HTTP 请求仍未停止")
    await button("下载文件", slow).waitFor()
    console.log("通过：下载中取消，回环服务确认连接已中止")
    const remote = row("远端图片样本")
    const picture = button("预览图片", remote).locator("img")
    await picture.evaluate((img) => img.decode())
    assert.equal(await remote.getByText(/^.图片. 远端图片样本/).count(), 0)
    assert.equal(requests.length, 1)
    const url = await picture.getAttribute("src")
    assert.match(url, /^jiying-media:[/][/]sdk[/][a-f0-9-]+$/)
    assert.ok(!url.includes(remoteId))
    await clearCache()
    const openWindow = async (area, label = "预览图片") => {
      const wait = app.waitForEvent("window", { timeout: 10000 })
      await button(label, area).click()
      const preview = await wait
      preview.setDefaultTimeout(10000)
      await preview.waitForFunction(
        () => !!window.mediaPreview && !!document.querySelector("main img, main video"),
      )
      assert.equal(await preview.evaluate(() => !!window.desktop), false)
      return preview
    }
    const preview = await openWindow(remote)
    const other = await preview.locator("main img").getAttribute("src")
    assert.notEqual(other, url)
    const forbidden = (where, src) =>
      where.evaluate(async (value) => {
        try {
          return (await fetch(value)).status === 404
        } catch {
          return true
        }
      }, src)
    assert.ok(await forbidden(page, other))
    assert.ok(await forbidden(preview, url))
    await preview.locator("main img").evaluate((img) => img.decode())
    await button("下载", preview).click()
    await preview.getByText("已另存文件", { exact: true }).waitFor()
    assert.deepEqual(readFileSync(output), png)
    unlinkSync(output)
    await button("打开所在文件夹", preview).click()
    await preview.getByText("已打开文件所在文件夹", { exact: true }).waitFor()
    assert.deepEqual(readFileSync(output), png)
    assert.equal(requests.length, 1)
    const closed = preview.waitForEvent("close")
    await preview
      .evaluate(() => window.mediaPreview.windowControls.close().catch(() => {}))
      .catch(() => {})
    await closed
    await focusMain(app, page)
    await feed.getByRole("button", { name: /聊天记录.*3 条/ }).click()
    await dialog.locator("strong").filter({ hasText: "合并正文" }).waitFor()
    await dialog.locator('img[alt="表情"]').evaluate((img) => img.decode())
    await dialog.getByRole("button", { name: /聊天记录.*1 条/ }).click()
    const inner = page.getByRole("dialog", { name: "聊天记录", exact: true }).last()
    const nested = button("预览图片", inner).locator('img[alt="嵌套图片"]')
    await nested.evaluate((img) => img.decode())
    const nestedUrl = await nested.getAttribute("src")
    assert.ok(nestedUrl !== url && !nestedUrl.includes(remoteId))
    const nestedPreview = await openWindow(inner)
    await button("打开所在文件夹", nestedPreview).waitFor()
    const dismissed = nestedPreview.waitForEvent("close")
    revoke(bundle)
    await dismissed
    await dialog.waitFor({ state: "hidden" })
    assert.ok(await forbidden(page, nestedUrl))
    assert.ok(!(await forbidden(page, url)), "同文件的其他可见消息保留独立授权")
    console.log("通过：合并转发展示 Markdown、表情和嵌套图片；父消息撤回同步关闭详情和预览")
    await focusMain(app, page)
    await messageAction(page, remote, "收起")
    assert.ok(await forbidden(page, url))
    await button("查看图片", remote).click()
    await picture.evaluate((img) => img.decode())
    assert.equal(requests.length, 1, "使用中的缓存不被清理")
    await messageAction(page, remote, "收起")
    assert.ok((await clearCache()).removed > 0)
    await button("查看图片", remote).click()
    await picture.evaluate((img) => img.decode())
    assert.equal(requests.length, 2)
    console.log("通过：合成群头像、远端附件缓存与释放、独立预览跨窗拒绝、模拟对话框另存回读")
    await text.fill("附件期间保留草稿")
    await button("上传文件").click()
    await dialog.getByRole("heading", { name: "发送文件" }).waitFor()
    await button("发送", dialog).click()
    const failed = feed
      .locator('article[data-delivery="failed"]')
      .filter({ hasText: "待发样本.bin" })
    await failed.waitFor()
    unlinkSync(source)
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, source)
    await button("下载文件", failed).click()
    await page.getByText("文件已另存", { exact: true }).first().waitFor()
    assert.deepEqual(readFileSync(source), original)
    unlinkSync(source)
    await button("重试发送消息", failed).click()
    const sent = row("待发样本.bin")
    await sent.waitFor()
    const attempts = uploads.filter((item) => item.kind === "file")
    assert.equal(attempts.length, 2)
    assert.equal(attempts[0].key, attempts[1].key)
    assert.deepEqual(attempts[1].bytes, original)
    await button("下载文件", sent).click()
    await button("打开所在文件夹", sent).waitFor()
    assert.deepEqual(readFileSync(source), original)
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, output)
    await messageAction(page, sent, "另存为")
    await sent.getByText(/未能另存/).waitFor()
    assert.deepEqual(readFileSync(output), png)
    console.log("通过：文件首次拒收，删除原件后读取待发副本、同键重试，另存拒绝覆盖")
    await messageAction(page, row("聊天记录第84条"), "回复")
    await text.evaluate(
      (node, bytes) => {
        const data = new DataTransfer()
        data.items.add(new File([new Uint8Array(bytes)], "粘贴.png", { type: "image/png" }))
        node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }))
      },
      [...png],
    )
    await dialog.locator("img").evaluate((img) => img.decode())
    await dialog.getByLabel("图片说明").fill("粘贴图片样本")
    await dialog.getByLabel("图片说明").press("Enter")
    await row("粘贴图片样本").waitFor()
    assert.equal(rows.at(-1).reply_to_message_id, rows[83].id)
    assert.equal(await text.inputValue(), "附件期间保留草稿")
    assert.equal(await button("取消回复").count(), 0)
    await text.evaluate(async (node) => {
      const canvas = document.createElement("canvas")
      canvas.width = 320
      canvas.height = 180
      const ctx = canvas.getContext("2d"),
        stream = canvas.captureStream(30)
      const record = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" })
      const chunks = []
      record.ondataavailable = (e) => chunks.push(e.data)
      const done = new Promise((resolve) => {
        record.onstop = resolve
      })
      record.start()
      for (let i = 0; i < 18; i++) {
        ctx.fillStyle = i % 2 ? "#003366" : "#669933"
        ctx.fillRect(0, 0, 320, 180)
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      record.stop()
      await done
      stream.getTracks().forEach((t) => t.stop())
      // WebM 允许的 Void 元素，用于覆盖多 MiB 文件读取，避免依赖外部编码器或本地视频。
      chunks.push(Uint8Array.of(0xec, 0x10, 0x80, 0, 0), new Uint8Array(8 * 1024 * 1024))
      const transfer = new DataTransfer()
      transfer.items.add(new File(chunks, "合成视频.webm", { type: "video/webm" }))
      node.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }))
    })
    await dialog.locator("video").waitFor()
    await button("发送", dialog).click()
    const video = feed
      .locator("article:not([data-delivery])")
      .filter({ has: page.getByTitle("合成视频.webm") })
    const playback = await openWindow(video, "下载并播放视频")
    const sourceURL = await playback.locator("main video").getAttribute("src")
    const ranges = await playback.evaluate(async (src) => {
      const read = await fetch(src, { headers: { range: "bytes=-8" } })
      return [read.status, [...new Uint8Array(await read.arrayBuffer())]]
    }, sourceURL)
    assert.equal(ranges[0], 206)
    assert.deepEqual(ranges[1], [...uploads.find((u) => u.kind === "video").bytes.subarray(-8)])
    await playback.waitForFunction(() => document.querySelector("main video")?.videoWidth === 320)
    await playback.locator("main video").evaluate((node) => {
      node.pause()
      node.currentTime = 0.1
    })
    await playback.waitForFunction(() => {
      const node = document.querySelector("main video")
      return node && !node.seeking && node.currentTime > 0
    })
    const done = playback.waitForEvent("close")
    await playback
      .evaluate(() => window.mediaPreview.windowControls.close().catch(() => {}))
      .catch(() => {})
    await done
    await focusMain(app, page)
    console.log("通过：合成粘贴图片、引用消费与文字保留、拖入 WebM、视频解码和末段 Range")
    // 仅在验证进程中替换授权答复与媒体源，真实 Electron 会话的设备权限仍为拒绝。
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("desktop-sdk:microphone")
      let session = 0
      ipcMain.handle("desktop-sdk:microphone", () => ({ ok: true, data: "mock-" + ++session }))
      ipcMain.removeHandler("desktop-sdk:voice-stream")
      ipcMain.handle("desktop-sdk:voice-stream", (event, { token, action, pcm }) => {
        if (action === "audio" && pcm.byteLength > 0) {
          event.sender.send("desktop-sdk:voice-transcript", {
            token,
            state: "partial",
            text: "实时识别样本",
          })
        } else if (action === "commit") {
          event.sender.send("desktop-sdk:voice-transcript", {
            token,
            state: "completed",
            text: "转录文字样本",
          })
        }
        return { ok: true, data: null }
      })
    })
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        if (!constraints.audio || constraints.video) throw Error("非纯音频请求")
        const ctx = new AudioContext(),
          dest = ctx.createMediaStreamDestination(),
          silent = ctx.createConstantSource()
        silent.offset.value = 0
        silent.connect(dest)
        silent.start()
        await ctx.resume()
        window.voiceTest = { ctx, stream: dest.stream }
        return dest.stream
      }
    })
    async function recordSample() {
      await button("语音输入").click()
      await button("正在录音").waitFor()
      await page.getByText("实时识别样本", { exact: true }).waitFor()
      await button("正在录音").click()
      await dialog.getByText("转录文字样本", { exact: true }).waitFor()
      await dialog.locator("audio").evaluate(async (audio) => {
        await audio.play()
        audio.pause()
      })
      assert.equal(
        await page.evaluate(async () => {
          await window.voiceTest.ctx.close()
          return window.voiceTest.stream.active
        }),
        false,
      )
    }
    await recordSample()
    await button("取消", dialog).click()
    assert.equal(await text.inputValue(), "附件期间保留草稿")
    await text.focus()
    await text.evaluate((field) => field.setSelectionRange(field.value.length, field.value.length))
    await recordSample()
    await button("发送文字", dialog).click()
    assert.equal(await text.inputValue(), "附件期间保留草稿转录文字样本")
    assert.equal(uploads.length, 4)
    await text.fill("附件期间保留草稿")
    await recordSample()
    await button("发送语音", dialog).click()
    const voice = row("语音样本")
    await button("播放语音", voice).click()
    await page.waitForFunction(() => document.querySelector("article audio")?.readyState >= 1)
    assert.ok(uploads.find((r) => r.kind === "voice").bytes.length > 0)
    assert.equal(await text.inputValue(), "附件期间保留草稿")
    assert.equal(uploads.length, 5)
    await voice.scrollIntoViewIfNeeded()
    await expectRead(app, page)
    console.log("通过：合成静音轨录制、实时转录与试听、取消、文字仅入草稿、单独发送语音")
    const videoPreview = await openWindow(video, "播放视频")
    await videoPreview.waitForFunction(
      () => document.querySelector("main video")?.videoWidth === 320,
    )
    const src = await videoPreview.locator("main video").getAttribute("src")
    assert.ok(await forbidden(page, src))
    return { videoPreview, src: await voice.locator("audio").getAttribute("src") }
  }
  return { avatar, senderAvatar, binary, urls, upload, verify }
}
