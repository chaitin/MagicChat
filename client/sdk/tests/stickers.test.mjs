import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createClient, readMessageBody } from '../dist/typescript/index.js'
import { desktopHost } from '../dist/hosts/desktop.js'
import { fixture, uid, waitFor } from './fixture.mjs'

const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64')
const builtin = { id: 'builtin:0002', name: '🥳', url: '/assets/2.webp' }
const empty = { initialized: false, builtinItems: [], items: [] }
const path = '/me/stickers'

async function library(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-stickers-'))
  const userId = uid(),
    clients = [],
    requests = [],
    images = [],
    uploads = []
  const items = [],
    entries = new Map([[builtin.id, builtin]])
  const state = { active: 0, peak: 0, hold: null, image: webp }
  const server = createServer(async (req, res) => {
    const url = req.url
    const ok = (data) => res.end(JSON.stringify({ success: true, data }))
    if (url === '/api/client/me') return ok({ user: { id: userId } })
    if (url.startsWith('/assets/')) {
      images.push({ url, headers: req.headers })
      state.peak = Math.max(state.peak, ++state.active)
      if (state.active === 4) state.full?.resolve()
      res.on('close', () => {
        if (!res.writableEnded) state.aborted?.resolve()
      })
      state.started?.resolve()
      await state.hold?.promise
      state.active--
      if (state.missing?.has(url)) {
        res.writeHead(404)
        return res.end()
      }
      res.setHeader('Content-Type', 'image/webp')
      return res.end(state.image)
    }
    if (!url.includes('/stickers')) return ok({ conversations: [], has_more: false })
    requests.push(req.method + ' ' + url)
    if (url.startsWith('/api/client/stickers/')) {
      const item = entries.get(url.split('/').pop())
      return item ? ok(item) : res.end(JSON.stringify({ success: false, error: { code: 'not_found' } }))
    }
    if (req.method === 'GET') return ok({ builtin_items: [entries.get(builtin.id)], items })
    if (req.method === 'DELETE') {
      const i = items.findIndex((it) => it.id === url.split('/').pop())
      if (i >= 0) items.splice(i, 1)
      return ok({})
    }
    const parts = []
    for await (const part of req) parts.push(part)
    const data = Buffer.concat(parts)
    if (req.headers['content-type'].startsWith('multipart/')) {
      const form = await new Response(data, {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData()
      const file = form.get('file')
      uploads.push({
        name: file.name,
        type: file.type,
        bytes: Buffer.from(await file.arrayBuffer()),
      })
      if (file.size > 512 * 1024) {
        res.writeHead(413)
        return res.end(JSON.stringify({ success: false, error: { code: 'request_too_large' } }))
      }
      const item = {
        id: uid(),
        name: form.get('name'),
        url: '/assets/upload.webp',
      }
      entries.set(item.id, item)
      items.unshift(item)
      if (state.loseUploadReceipt) return res.destroy()
      return ok(item)
    }
    const item = entries.get(JSON.parse(data).sticker_id)
    const index = items.findIndex((stored) => stored.id === item.id)
    if (index === -1) items.unshift(item)
    else items[index] = item
    ok(item)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const start = async (online = true, user = userId) => {
    const client = await createClient({
      serverId: 'local',
      userId: user,
      serverUrl: 'http://127.0.0.1:' + server.address().port,
      online,
      host: desktopHost({ directory: dir, session: { token: 'test-only' } }),
    })
    clients.push(client)
    await client.start()
    return client
  }
  t.after(async () => {
    state.hold?.resolve()
    for (const c of clients) await c.close()
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, start, entries, state, requests, images, uploads }
}

test('切换离线取消传输，释放所有等待者；重连后同一 ID 可以重新下载', { timeout: 10000 }, async (t) => {
  const { start, state, images } = await library(t)
  const c = await start()
  state.hold = Promise.withResolvers()
  state.started = Promise.withResolvers()
  state.aborted = Promise.withResolvers()
  const first = assert.rejects(c.stickers.acquireImage(builtin.id), { code: 'cancelled' })
  const second = assert.rejects(c.stickers.getImage(builtin.id), { code: 'cancelled' })
  await state.started.promise
  await c.setOnline(false)
  await Promise.all([first, second, state.aborted.promise])
  assert.equal(await c.stickers.getImage(builtin.id, { cacheOnly: true }), null)
  state.hold.resolve()
  await c.setOnline(true)
  await c.stickers.getImage(builtin.id)
  assert.equal(images.length, 2)
  assert.deepEqual(await c.stickers.clearCache(), { removed: 1, skipped: 0 })
})

test('磁盘删除失败不丢失缓存索引，恢复后可重试清理', async (t) => {
  const { start } = await library(t)
  const c = await start()
  const file = fileURLToPath((await c.stickers.getImage(builtin.id)).localUri)
  renameSync(file, file + '.saved')
  mkdirSync(file)
  await assert.rejects(c.stickers.clearCache())
  rmdirSync(file)
  renameSync(file + '.saved', file)
  assert.deepEqual(await c.stickers.getUsage(), { count: 1, sizeBytes: webp.length })
  assert.deepEqual(await c.stickers.clearCache(), { removed: 1, skipped: 0 })
  assert.equal((await c.stickers.getUsage()).count, 0)
  assert.deepEqual(await c.stickers.get(builtin.id), builtin)
})

test('只读列表和订阅不联网；手动刷新合并请求，收藏串行提交且保留顺序', async (t) => {
  const { start, requests } = await library(t)
  const c = await start(),
    initial = Promise.withResolvers(),
    changed = Promise.withResolvers()
  const stop = c.stickers.watch((v) => {
    if (v.initialized) changed.resolve(v)
    else initial.resolve(v)
  }, initial.reject)
  assert.deepEqual(await initial.promise, empty)
  assert.deepEqual(await c.stickers.list(), empty)
  assert.equal(await c.stickers.getImage(builtin.id, { cacheOnly: true }), null)
  assert.deepEqual(requests, [])
  const [first, second, added] = await Promise.all([
    c.stickers.refresh(),
    c.stickers.refresh(),
    c.stickers.add(builtin.id),
  ])
  assert.deepEqual(first, second)
  assert.deepEqual(first, {
    initialized: true,
    builtinItems: [builtin],
    items: [],
  })
  assert.deepEqual(added, { sticker: builtin, syncPending: false })
  assert.equal((await changed.promise).initialized, true)
  assert.deepEqual(await c.stickers.get(builtin.id), builtin)
  assert.deepEqual(requests, ['GET /api/client/me/stickers', 'POST /api/client/me/stickers'])
  await c.stickers.add(builtin.id)
  assert.deepEqual((await c.stickers.list()).items, [builtin])
  stop()
  await c.close()
  const other = await start(false, uid())
  assert.deepEqual(await other.stickers.list(), empty)
  const offline = await start(false)
  assert.deepEqual((await offline.stickers.list()).items, [builtin])
  await assert.rejects(offline.stickers.refresh(), { code: 'offline' })
  await assert.rejects(offline.stickers.remove(builtin.id), {
    code: 'offline',
  })
  assert.deepEqual((await offline.stickers.list()).items, [builtin])
})

test('缺失详情及图片只取一次；公开下载无凭据，缓存损坏可恢复，独立持有保护清理', async (t) => {
  const { start, requests, images, state } = await library(t)
  const c = await start()
  const [a, b, ...plain] = await Promise.all([
    c.stickers.acquireImage(builtin.id),
    c.stickers.acquireImage(builtin.id),
    ...Array.from({ length: 8 }, () => c.stickers.getImage(builtin.id)),
  ])
  assert.equal(plain[0].localUri, a.localUri)
  assert.deepEqual(requests, ['GET /api/client/stickers/builtin:0002'])
  assert.equal(images.length, 1)
  assert.equal(images[0].headers.authorization, undefined)
  assert.equal(images[0].headers.cookie, undefined)
  assert.deepEqual(readFileSync(fileURLToPath(b.localUri)), webp)
  await Promise.all([a.release(), a.release()])
  assert.deepEqual(await c.storage.clearCache(), { removed: 0, skipped: 1 })
  await b.release()
  assert.deepEqual((await c.storage.getUsage()).stickers, {
    count: 1,
    sizeBytes: webp.length,
  })
  writeFileSync(fileURLToPath(a.localUri), 'short')
  assert.equal(await c.stickers.getImage(builtin.id, { cacheOnly: true }), null)
  const restored = await c.stickers.getImage(builtin.id)
  assert.notEqual(restored.localUri, a.localUri)
  assert.equal(images.length, 2)
  rmSync(fileURLToPath(restored.localUri))
  state.image = Buffer.from('not webp')
  await assert.rejects(c.stickers.getImage(builtin.id), {
    code: 'invalid_sticker_image',
  })
  state.image = webp
  await c.stickers.getImage(builtin.id)
  assert.deepEqual(await c.storage.clearCache(), { removed: 1, skipped: 0 })
  assert.deepEqual(await c.stickers.getUsage(), { count: 0, sizeBytes: 0 })
  assert.deepEqual(await c.stickers.get(builtin.id), builtin)
  assert.equal(requests.length, 1)
})

test('超过 512 KiB 的内置原图可下载和缓存，上传时由服务端拒绝', async (t) => {
  const { start, state, uploads, images } = await library(t)
  const metadata = Buffer.alloc(8 + 512 * 1024, 0x20)
  metadata.write('XMP ')
  metadata.writeUInt32LE(metadata.length - 8, 4)
  state.image = Buffer.concat([webp, metadata])
  state.image.writeUInt32LE(state.image.length - 8, 4)

  const c = await start()
  const image = await c.stickers.getImage(builtin.id)
  const source = fileURLToPath(image.localUri)
  assert.deepEqual(readFileSync(source), state.image)
  assert.deepEqual(await c.stickers.getImage(builtin.id, { cacheOnly: true }), image)
  assert.equal(images.length, 1)
  await assert.rejects(c.stickers.upload({ name: builtin.name, source }), { code: 'request_too_large' })
  assert.equal(uploads.length, 1)
  assert.deepEqual(uploads[0].bytes, state.image)
})

test('同时下载不超过四张，取消单个持有者不会取消其他等待者或泄漏持有', { timeout: 10000 }, async (t) => {
  const { start, entries, images, state } = await library(t)
  const c = await start()
  const ids = Array.from({ length: 7 }, (_, i) => {
    const id = uid()
    entries.set(id, { id, name: '表情', url: '/assets/' + i + '.webp' })
    return id
  })
  state.hold = Promise.withResolvers()
  state.full = Promise.withResolvers()
  const ctl = new AbortController()
  const cancelled = c.stickers.acquireImage(ids[0], { signal: ctl.signal })
  const all = Promise.all(ids.map((id) => c.stickers.getImage(id)))
  await state.full.promise
  ctl.abort()
  await assert.rejects(cancelled, { code: 'cancelled' })
  state.hold.resolve()
  await all
  assert.equal(images.length, 7)
  assert.equal(state.peak, 4)
  assert.deepEqual(await c.stickers.clearCache(), { removed: 7, skipped: 0 })
})

test('上传使用独立名称字段，直接转为缓存，取消收藏和离线重启后仍可读', async (t) => {
  const { start, uploads, images, dir } = await library(t)
  const c = await start()
  const source = join(dir, 'local.webp')
  writeFileSync(source, webp)
  await assert.rejects(c.stickers.upload({ name: ' ', source }), {
    code: 'invalid_sticker_name',
  })
  const { sticker, syncPending } = await c.stickers.upload({
    name: '  收到  ',
    source,
  })
  assert.equal(sticker.name, '收到')
  assert.equal(syncPending, false)
  assert.deepEqual(uploads, [{ name: 'sticker.webp', type: 'image/webp', bytes: webp }])
  assert.deepEqual(await c.stickers.list(), { ...empty, items: [sticker] })
  const local = await c.stickers.getImage(sticker.id, { cacheOnly: true })
  assert.deepEqual(readFileSync(fileURLToPath(local.localUri)), webp)
  await c.stickers.refresh()
  await c.stickers.remove(sticker.id)
  await c.stickers.remove(sticker.id)
  await c.close()
  const offline = await start(false)
  assert.deepEqual(await offline.stickers.getImage(sticker.id), local)
  assert.equal(images.length, 0)
  assert.deepEqual((await offline.stickers.list()).items, [])
  assert.deepEqual(await offline.stickers.get(sticker.id), sticker)
  assert.deepEqual(await offline.stickers.clearCache(), {
    removed: 1,
    skipped: 0,
  })
  await assert.rejects(offline.stickers.getImage(sticker.id), {
    code: 'offline',
  })
})

test('表情发送仅入普通消息队列，支持引用，原始协议和类型化读取互相独立', async (t) => {
  const cid = uid(),
    reply = uid()
  const { start, requests } = await fixture(t, ({ path, body, userId }) => {
    if (path === '/conversations/' + cid + '/messages')
      return {
        message: {
          ...body,
          id: uid(),
          seq: 1,
          conversation_id: cid,
          sender: { id: userId, type: 'user' },
          summary: '[表情] 🥳',
        },
      }
  })
  const c = await start(false)
  await assert.rejects(c.messages.sendSticker({ conversationId: cid, stickerId: '../bad' }), {
    code: 'invalid_sticker_id',
  })
  const pending = await c.messages.sendSticker({
    conversationId: cid,
    stickerId: builtin.id,
    replyToMessageId: reply,
  })
  assert.deepEqual(readMessageBody(pending.body), {
    type: 'sticker',
    stickerId: builtin.id,
  })
  assert.equal(pending.summary, '[表情]')
  assert.equal((await c.messages.pending()).length, 1)
  const done = waitFor(c, 'message.send_status_changed', (v) => v.sendStatus === 'sent')
  await c.setOnline(true)
  assert.equal((await done).summary, '[表情] 🥳')
  const sent = requests.find((r) => r.path.endsWith('/messages') && r.body?.client_message_id)
  assert.deepEqual(sent.body.body, { type: 'sticker', sticker_id: builtin.id })
  assert.equal(sent.body.reply_to_message_id, reply)
  assert.equal(
    requests.some((r) => r.path.includes('stickers')),
    false,
  )
})

test('v5 账号升级保留草稿，失败刷新保留上一次完整快照', async (t) => {
  let fail = false
  const { directory, start } = await fixture(t, ({ path: p }) =>
    p === path
      ? fail
        ? { builtin_items: [], items: [{}] }
        : { builtin_items: [builtin], items: [] }
      : undefined,
  )
  const first = await start(false)
  await first.close()
  const db = new DatabaseSync(join(directory, readdirSync(directory)[0], 'client.db'))
  const cid = uid()
  db.exec('DROP TABLE sticker_cache; DROP TABLE sticker_catalog; DROP TABLE stickers; PRAGMA user_version=5')
  db.prepare('INSERT INTO drafts VALUES(?,?,0)').run(
    Buffer.from(cid.replaceAll('-', ''), 'hex'),
    JSON.stringify({ content: '保留' }),
  )
  db.close()
  const c = await start()
  assert.deepEqual(await c.drafts.get(cid), { content: '保留' })
  assert.deepEqual(await c.stickers.list(), empty)
  const list = await c.stickers.refresh()
  fail = true
  await assert.rejects(c.stickers.refresh(), { code: 'bad_response' })
  assert.deepEqual(await c.stickers.list(), list)
})
test('上传已被服务端确认但目录写入失败时不重传，只能通过手动刷新恢复', async (t) => {
  const { start, dir, uploads, requests } = await library(t)
  const first = await start(false)
  await first.close()
  const db = new DatabaseSync(join(dir, readdirSync(dir)[0], 'client.db'))
  db.exec(
    "CREATE TRIGGER fail_add BEFORE UPDATE ON sticker_catalog WHEN NEW.initialized=0 BEGIN SELECT RAISE(ABORT, 'write failed'); END",
  )
  db.close()
  const source = join(dir, 'sticker.webp')
  writeFileSync(source, webp)
  const c = await start()
  const { sticker, syncPending } = await c.stickers.upload({ name: '收到', source })
  assert.equal(syncPending, true)
  assert.deepEqual(await c.stickers.list(), empty)
  assert.deepEqual(requests, ['POST /api/client/me/stickers'])
  assert.deepEqual((await c.stickers.refresh()).items, [sticker])
  assert.equal(uploads.length, 1)
})

test('从失效地址恢复只补查一次详情；同一 ID 共享换址，旧地址不无限重试', async (t) => {
  const { start, entries, images, requests, state } = await library(t)
  const c = await start()
  const id = uid(),
    old = { id, name: '大笑', url: '/assets/old.webp' }
  entries.set(id, old)
  await c.stickers.get(id)
  const next = { ...old, url: '/assets/new.webp' }
  entries.set(id, next)
  state.missing = new Set([old.url])
  const downloads = await Promise.all([c.stickers.getImage(id), c.stickers.getImage(id)])
  assert.equal(downloads[0].localUri, downloads[1].localUri)
  assert.deepEqual(
    images.map((r) => r.url),
    [old.url, next.url],
  )
  assert.deepEqual(requests, Array(2).fill('GET /api/client/stickers/' + id))
  assert.deepEqual(await c.stickers.get(id), next)
  await c.stickers.clearCache()
  state.missing.add(next.url)
  await assert.rejects(c.stickers.getImage(id), { code: 'url_expired' })
  assert.equal(requests.length, 3)
  assert.equal(images.length, 3)
  assert.deepEqual(await c.stickers.list(), empty)
})

test('重复收藏时仅元数据变化会通知，换址也会更新目录订阅', async (t) => {
  const { start, entries, state } = await library(t)
  const c = await start()
  const item = { id: uid(), name: '收藏', url: '/assets/original.webp' }
  entries.set(item.id, item)
  await c.stickers.add(item.id)
  const events = []
  const stop = c.subscribe((event) => {
    if (event.name === 'stickers.changed') events.push(event)
  })
  await c.stickers.add(item.id)
  assert.equal(events.length, 0)
  const updated = { ...item, name: '新名字' }
  entries.set(item.id, updated)
  await c.stickers.add(item.id)
  assert.equal(events.length, 1)
  assert.deepEqual((await c.stickers.list()).items, [updated])
  const moved = { ...updated, url: '/assets/moved.webp' }
  entries.set(item.id, moved)
  state.missing = new Set([item.url])
  await c.stickers.getImage(item.id)
  assert.equal(events.length, 2)
  assert.deepEqual((await c.stickers.list()).items, [moved])
  stop()
})

test('上传已创建但丢失回执：错误不可自动重试，刷新列表即可找回', async (t) => {
  const { start, dir, state, uploads } = await library(t)
  const c = await start()
  const source = join(dir, 'retry.webp')
  writeFileSync(source, webp)
  state.loseUploadReceipt = true
  await assert.rejects(c.stickers.upload({ name: '不重传', source }), {
    code: 'network',
    category: 'network',
    outcome: 'unknown',
    retryable: false,
  })
  assert.equal((await c.stickers.refresh()).items[0].name, '不重传')
  assert.equal(uploads.length, 1)
  await c.setOnline(false)
  await assert.rejects(c.stickers.refresh(), { code: 'offline', retryable: true })
})

// 用稀疏文件填满真实配额，不传输 256 MiB 图片，也不修改运行时上限。
async function fullCache(t) {
  const { start, dir } = await library(t)
  const init = await start(false)
  await init.close()
  const root = join(dir, readdirSync(dir)[0])
  const db = new DatabaseSync(join(root, 'client.db'))
  const size = 512 * 1024
  const insert = db.prepare('INSERT INTO stickers(id,name,url) VALUES(?,?,?)')
  const cache = db.prepare("INSERT INTO sticker_cache VALUES(?,'original',?,?,?)")
  const ids = []
  db.exec('BEGIN')
  for (let n = 0; n < 512; n++) {
    const id = uid(),
      file = uid(),
      filename = join(root, 'attachments', file)
    writeFileSync(filename, '')
    truncateSync(filename, size)
    insert.run(id, '已缓存', '/assets/stored.webp')
    cache.run(id, file, size, n)
    ids.push(id)
  }
  db.exec('COMMIT')
  db.close()
  return { c: await start(), ids }
}

test('超出 256 MiB 按写入时间淘汰，跳过持有项，不按访问时间或收藏状态删除元数据', async (t) => {
  const { c, ids } = await fullCache(t)
  const held = await c.stickers.acquireImage(ids[0])
  await c.stickers.getImage(ids[1])
  await c.stickers.getImage(builtin.id)
  const cached = (id) => c.stickers.getImage(id, { cacheOnly: true })
  assert.ok(await cached(ids[0]))
  assert.equal(await cached(ids[1]), null)
  assert.ok(await cached(ids[2]))
  assert.equal((await c.stickers.get(ids[1])).name, '已缓存')
  assert.deepEqual(await c.stickers.getUsage(), { count: 512, sizeBytes: 511 * 512 * 1024 + webp.length })
  await held.release()
})

test('全员持有时允许暂时超出软上限，最后一个持有者释放后自动补清', async (t) => {
  const { c, ids } = await fullCache(t)
  const held = await Promise.all(ids.map((id) => c.stickers.acquireImage(id)))
  const second = await c.stickers.acquireImage(ids[0])
  const newest = await c.stickers.acquireImage(builtin.id)
  assert.equal((await c.stickers.getUsage()).count, 513)
  await held[0].release()
  assert.equal((await c.stickers.getUsage()).count, 513)
  await second.release()
  assert.equal((await c.stickers.getUsage()).count, 512)
  assert.equal(await c.stickers.getImage(ids[0], { cacheOnly: true }), null)
  await Promise.all([...held.slice(1), newest].map((image) => image.release()))
})
test('解码失败只作废出错副本，迟到的旧句柄不删除新图', async (t) => {
  const { start, entries, images } = await library(t)
  const c = await start()
  const other = { id: uid(), name: '另一张', url: '/assets/other.webp' }
  entries.set(other.id, other)
  const untouched = await c.stickers.getImage(other.id)
  const first = await c.stickers.acquireImage(builtin.id)
  const second = await c.stickers.acquireImage(builtin.id)
  const old = fileURLToPath(first.localUri)
  writeFileSync(old, Buffer.alloc(webp.length))
  await first.release({ invalid: true })
  assert.equal(readFileSync(old).length, webp.length)
  assert.equal(await c.stickers.getImage(builtin.id, { cacheOnly: true }), null)
  const fresh = await c.stickers.acquireImage(builtin.id)
  assert.notEqual(fresh.localUri, first.localUri)
  await second.release({ invalid: true })
  assert.throws(() => readFileSync(old), { code: 'ENOENT' })
  assert.equal((await c.stickers.getImage(builtin.id)).localUri, fresh.localUri)
  assert.deepEqual(await c.stickers.getImage(other.id), untouched)
  assert.equal(images.length, 3)
  await fresh.release({ invalid: true })
  assert.equal(await c.stickers.getImage(builtin.id, { cacheOnly: true }), null)
  assert.deepEqual(await c.stickers.get(builtin.id), builtin)
})
test('缩略图不预取原图；两份资源独立持有、重启恢复、统计和清理', async (t) => {
  const { start, entries, images, requests } = await library(t)
  const id = builtin.id
  const thumbnailUrl = '/assets/thumbnails/2.webp'
  entries.set(id, { ...builtin, thumbnail_url: thumbnailUrl })
  const c = await start()
  const opts = { variant: 'thumbnail' }
  assert.equal(await c.stickers.getImage(id, { ...opts, cacheOnly: true }), null)
  assert.equal(requests.length, 0)
  const list = await c.stickers.refresh()
  assert.deepEqual(list.builtinItems, [{ ...builtin, thumbnailUrl }])
  const thumb = await c.stickers.acquireImage(id, opts)
  assert.deepEqual(
    images.map((i) => i.url),
    [thumbnailUrl],
  )
  assert.equal(await c.stickers.getImage(id, { cacheOnly: true }), null)
  const original = await c.stickers.getImage(id)
  assert.notEqual(thumb.localUri, original.localUri)
  assert.deepEqual(
    images.map((i) => i.url),
    [thumbnailUrl, builtin.url],
  )
  await thumb.release()
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.stickers.list()).builtinItems[0].thumbnailUrl, thumbnailUrl)
  const held = await offline.stickers.acquireImage(id, opts)
  assert.equal(held.localUri, thumb.localUri)
  assert.equal((await offline.stickers.getImage(id)).localUri, original.localUri)
  assert.deepEqual((await offline.storage.getUsage()).stickers, { count: 2, sizeBytes: 2 * webp.length })
  assert.deepEqual(await offline.stickers.clearCache(), { removed: 1, skipped: 1 })
  assert.equal(await offline.stickers.getImage(id, { cacheOnly: true }), null)
  assert.equal((await offline.stickers.getImage(id, opts)).localUri, held.localUri)
  await held.release()
  assert.deepEqual(await offline.storage.clearCache(), { removed: 1, skipped: 0 })
})

test('离线缺少缩略图时只借用已缓存原图，持有期间不可清理，联网后仍优先缩略图', async (t) => {
  const { start, entries, images, requests } = await library(t)
  const id = builtin.id
  const thumbnail = '/assets/thumbnails/2.webp'
  entries.set(id, { ...builtin, thumbnail_url: thumbnail })
  const online = await start()
  const original = await online.stickers.getImage(id)
  await online.close()
  const offline = await start(false)
  const requestCount = requests.length
  const held = await offline.stickers.acquireImage(id, { variant: 'thumbnail' })
  assert.equal(held.originalFallback, true)
  assert.equal(held.localUri, original.localUri)
  assert.deepEqual(await offline.stickers.clearCache(), { removed: 0, skipped: 1 })
  assert.equal(requests.length, requestCount)
  assert.deepEqual(images.map((v) => v.url), [builtin.url])
  await held.release()
  await offline.setOnline(true)
  const poster = await offline.stickers.getImage(id, { variant: 'thumbnail' })
  assert.notEqual(poster.localUri, original.localUri)
  assert.equal(poster.originalFallback, undefined)
  assert.deepEqual(images.map((v) => v.url), [builtin.url, thumbnail])
})

test('缩略图同址或旧服务没有缩略图时共用原图缓存和下载任务', async (t) => {
  const { start, entries, images } = await library(t)
  const c = await start()
  const item = { id: uid(), url: '/assets/static.webp', name: '静态', thumbnail_url: '/assets/static.webp' }
  entries.set(item.id, item)
  for (const id of [item.id, builtin.id]) {
    const [a, b] = await Promise.all([
      c.stickers.acquireImage(id, { variant: 'thumbnail' }),
      c.stickers.acquireImage(id, { variant: 'original' }),
    ])
    assert.equal(a.localUri, b.localUri)
    await a.release()
    await b.release()
  }
  assert.equal(images.length, 2)
  assert.equal((await c.stickers.getUsage()).count, 2)
  await assert.rejects(c.stickers.getImage(item.id, { variant: 'unknown' }), { code: 'invalid_variant' })
})

test('v6 升级后已下载原图和收藏顺序在离线状态仍可用', async (t) => {
  const { dir, start, images } = await library(t)
  const c = await start(false)
  await c.close()
  const root = join(dir, readdirSync(dir)[0])
  const db = new DatabaseSync(join(root, 'client.db'))
  db.exec('DROP TABLE sticker_cache; DROP TABLE sticker_catalog; DROP TABLE stickers;')
  db.exec(readFileSync('core/src/store/migrations/006_stickers.sql', 'utf8'))
  const file = uid()
  writeFileSync(join(root, 'attachments', file), webp)
  db.prepare('INSERT INTO stickers VALUES(?,?,?,?,?,?)').run(
    builtin.id,
    builtin.name,
    builtin.url,
    file,
    webp.length,
    12,
  )
  db.prepare('UPDATE sticker_catalog SET initialized=1,personal_ids=?').run(JSON.stringify([builtin.id]))
  db.close()
  const upgraded = await start(false)
  assert.deepEqual(await upgraded.stickers.list(), { ...empty, initialized: true, items: [builtin] })
  const original = await upgraded.stickers.getImage(builtin.id)
  assert.deepEqual(readFileSync(fileURLToPath(original.localUri)), webp)
  assert.equal(images.length, 0)
})
