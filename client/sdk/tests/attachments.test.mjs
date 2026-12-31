import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { accountKey } from '../dist/hosts/runtime.js'
import { createClient } from '../dist/typescript/index.js'
import { desktopHost } from '../dist/hosts/desktop.js'

const uid = () => crypto.randomUUID()
test('附件暂存等待期间不同会话可以落盘，同会话按受理先后排序', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-admit-'))
  const { runEngine } = await import('../dist/hosts/runtime.js')
  const { openNodeDatabase } = await import('../dist/hosts/desktop/database.js')
  const staged = Promise.withResolvers(),
    release = Promise.withResolvers()
  const c = await createClient({
    serverId: 'local',
    serverUrl: 'http://127.0.0.1',
    userId: uid(),
    online: false,
    host: async (_, receive) => {
      const engine = await runEngine(
        readFileSync('dist/core.wasm'),
        {
          db: openNodeDatabase(root, 'a'.repeat(64)),
          files: {
            stage: async () => {
              staged.resolve()
              await release.promise
              return 10
            },
          },
        },
        receive,
      )
      return { post: engine.input, close: engine.close }
    },
  })
  t.after(async () => {
    release.resolve()
    await c.close()
    rmSync(root, { recursive: true, force: true })
  })
  await c.start()
  const a = uid(),
    b = uid(),
    type = 'text',
    content = '文字'
  const file = c.messages.sendFile({ conversationId: a, source: 'hold.txt' }, { priority: 'low' })
  await staged.promise
  const same = c.messages.send({ conversationId: a, body: { type, content } }, { priority: 'high' })
  const other = c.messages.send({ conversationId: b, body: { type, content } })
  const result = await Promise.race([
    other,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500)
      timer.unref()
    }),
  ])
  release.resolve()
  const [first, second] = await Promise.all([file, same, other])
  assert.ok(result, '会话 B 不应等待会话 A 的文件暂存')
  assert.ok(result.localId < first.localId && first.localId < second.localId)
})
test('前一条附件暂存失败后，原会话释放受理位置，后续文字仍可用', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-stage-failure-'))
  const c = await createClient({
    serverId: 'stage',
    userId: uid(),
    serverUrl: 'http://127.0.0.1',
    online: false,
    host: desktopHost({ directory, session: { token: 'test' } }),
  })
  t.after(async () => {
    await c.close()
    rmSync(directory, { recursive: true, force: true })
  })
  await c.start()
  const conversationId = uid()
  const failed = c.messages.sendFile({ conversationId, source: join(directory, 'missing.txt') })
  const ok = c.messages.send({ conversationId, body: { type: 'text', content: '下一条' } })
  await assert.rejects(failed)
  const sent = await ok
  assert.deepEqual(
    (await c.messages.pending()).map((m) => m.localId),
    [sent.localId],
  )
})
test('旧库升级保留草稿，离线批量查状态不联网；文件变短后索引失效', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-local-'))
  const target = { serverId: 'local', serverUrl: 'http://127.0.0.1', userId: uid() }
  const root = join(directory, await accountKey(target))
  mkdirSync(root)
  const db = new DatabaseSync(join(root, 'client.db'))
  db.exec(readFileSync('core/src/store/migrations/001_base.sql', 'utf8'))
  const draftId = uid(),
    fileId = uid()
  db.prepare('INSERT INTO drafts VALUES (?,?,0)').run(
    Buffer.from(draftId.replaceAll('-', ''), 'hex'),
    JSON.stringify({ content: '还在' }),
  )
  db.close()
  const start = async () => {
    const client = await createClient({
      ...target,
      online: false,
      host: desktopHost({ directory, session: { token: 'test' } }),
    })
    await client.start()
    return client
  }
  let c = await start()
  t.after(async () => {
    await c.close()
    rmSync(directory, { recursive: true })
  })
  assert.deepEqual(await c.drafts.get(draftId), { content: '还在' })
  const states = await c.attachments.getStates([fileId, uid(), fileId])
  assert.deepEqual(
    states.map((s) => s.status),
    Array(3).fill('not_downloaded'),
  )
  await assert.rejects(c.attachments.getState('../x'), { code: 'invalid_id' })
  await c.close()
  const db2 = new DatabaseSync(join(root, 'client.db'))
  assert.equal(db2.prepare('PRAGMA user_version').get().user_version, 9)
  db2
    .prepare(
      'INSERT INTO attachments(file_id,size_bytes,created_at,last_accessed_at) VALUES(?,4,0,0)',
    )
    .run(fileId)
  db2.close()
  const path = join(root, 'attachments', fileId)
  writeFileSync(path, '1234')
  c = await start()
  assert.equal((await c.attachments.getState(fileId)).status, 'downloaded')
  writeFileSync(path, '12')
  assert.equal((await c.attachments.getState(fileId)).status, 'not_downloaded')
  assert.deepEqual(await c.attachments.getUsage(), { count: 0, sizeBytes: 0 })
})

import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { waitFor } from './fixture.mjs'
import { fileURLToPath } from 'node:url'

async function filesFixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-files-'))
  const userId = uid(),
    contents = new Map(),
    links = [],
    downloads = [],
    uploads = [],
    messages = []
  const server = createServer(async (req, res) => {
    const respond = (data) => res.end(JSON.stringify({ success: true, data }))
    if (req.url === '/api/client/me') return respond({ user: { id: userId } })
    if (req.url.startsWith('/objects/')) {
      const id = req.url.split('/').pop()
      downloads.push(id)
      assert.equal(req.headers.authorization, undefined)
      assert.equal(req.headers.cookie, undefined)
      const row = contents.get(id)
      if (row.delay) {
        res.write('a')
        return
      }
      if (row.once) {
        row.once = false
        res.writeHead(403)
        res.end()
        return
      }
      res.end(row.bytes)
      return
    }
    const raw = []
    for await (const chunk of req) raw.push(chunk)
    if (req.url.startsWith('/api/client/v2/sync/state?') && messages.length) {
      return respond({
        conversations: [
          {
            id: messages[0].conversation_id,
            type: 'group',
            last_message_seq: messages.length,
            last_event_seq: 0,
            history_visible_from_seq: 1,
          },
        ],
      })
    }
    if (req.url === '/api/client/v2/sync/messages' && messages.length) {
      return respond({
        conversations: [
          { id: messages[0].conversation_id, messages, page: { has_more_before: false } },
        ],
      })
    }
    if (req.url.endsWith('/read-urls')) {
      const ids = JSON.parse(Buffer.concat(raw)).file_ids
      links.push(ids)
      if (ids.some((id) => !contents.has(id))) {
        res.writeHead(404)
        res.end(JSON.stringify({ success: false, error: { code: 'not_found' } }))
        return
      }
      return respond({
        urls: ids.map((file_id) => ({
          file_id,
          url: serverUrl + '/objects/' + file_id,
          size_bytes: contents.get(file_id).size,
        })),
      })
    }
    if (req.headers['content-type']?.includes('multipart/form-data')) {
      const form = await new Response(Buffer.concat(raw), {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData()
      const field = ['file', 'image', 'video', 'voice'].find((key) => form.has(key))
      const id = uid()
      const bytes = Buffer.from(await form.get(field).arrayBuffer())
      contents.set(id, { size: bytes.length, bytes })
      uploads.push({ field, form, id, path: req.url, bytes })
      if (options.rejectImages && field === 'image' && uploads.length <= options.rejectImages) {
        res.writeHead(400)
        res.end(JSON.stringify({ success: false, error: { code: 'invalid_request' } }))
        return
      }
      if (req.url.endsWith('/temporary-files'))
        return respond({ file: { id, size_bytes: bytes.length } })
      const cid = req.url.split('/')[4]
      return respond({
        message: {
          sender: { type: 'user', id: userId },
          id: uid(),
          client_message_id: form.get('client_message_id'),
          conversation_id: cid,
          seq: uploads.length,
          body: { file_id: id, size_bytes: bytes.length, type: field },
        },
      })
    }
    return respond({ conversations: [], has_more: false })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const serverUrl = 'http://127.0.0.1:' + server.address().port
  const target = { userId, serverId: 'local', serverUrl },
    instances = []
  const start = async (online = true) => {
    const c = await createClient({
      ...target,
      online,
      attachments: options,
      host: desktopHost({ directory, session: { token: 'only-for-test' } }),
    })
    instances.push(c)
    await c.start()
    return c
  }
  t.after(async () => {
    for (const c of instances) await c.close()
    server.closeAllConnections()
    server.close()
    rmSync(directory, { recursive: true })
  })
  return { start, contents, links, downloads, uploads, directory, messages }
}

test('批量取址与共享下载、离线重开、草稿保护及显式清理', async (t) => {
  const { start, contents, links, downloads } = await filesFixture(t)
  const a = uid(),
    b = uid(),
    draft = uid()
  for (const id of [a, b]) contents.set(id, { bytes: 'hello', size: 5 })
  let c = await start()
  const states = []
  const stop = c.attachments.subscribe(a, (s) => states.push(s.status))
  const [first, second, third] = await Promise.all([
    c.attachments.get(a),
    c.attachments.download(a),
    c.attachments.get(b),
  ])
  stop()
  assert.equal(first.localUri, second.localUri)
  assert.notEqual(first.localUri, third.localUri)
  assert.equal(links.length, 1)
  assert.equal(downloads.length, 2)
  assert.equal(readFileSync(new URL(first.localUri), 'utf8'), 'hello')
  assert.ok(states.includes('downloading'))
  assert.equal(states.at(-1), 'downloaded')
  await c.drafts.save(draft, { type: 'file', file_id: a })
  await c.close()
  c = await start(false)
  assert.equal((await c.attachments.get(a)).localUri, first.localUri)
  assert.equal(links.length, 1)
  assert.equal(downloads.length, 2)
  assert.equal((await c.attachments.clearCache()).removed, 1)
  assert.equal((await c.attachments.getUsage()).count, 1)
  await c.drafts.clear(draft)
  assert.ok(await c.attachments.remove(a))
  assert.ok(!existsSync(fileURLToPath(first.localUri)))
})

test('存储按账号和实际文件统计，定向清理跳过草稿、待发和持有句柄', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-storage-'))
  const clients = []
  t.after(async () => {
    for (const c of clients) await c.close()
    rmSync(directory, { recursive: true })
  })
  const cid = uid(),
    image = uid(),
    held = uid(),
    draft = uid(),
    pending = uid(),
    video = uid(),
    voice = uid(),
    file = uid(),
    other = uid()
  const items = [
    [image, 'image'],
    [held, 'image'],
    [draft, 'image'],
    [pending, 'image'],
    [video, 'video'],
    [voice, 'voice'],
    [file, 'file'],
    [other, null],
  ]
  const account = async () => {
    const target = { serverId: 'local', serverUrl: 'http://127.0.0.1', userId: uid() }
    const dir = join(directory, await accountKey(target))
    const open = async () => {
      const c = await createClient({
        ...target,
        online: false,
        host: desktopHost({ directory, session: { token: 'fixture' } }),
      })
      clients.push(c)
      await c.start()
      return c
    }
    const init = await open()
    await init.close()
    const db = new DatabaseSync(join(dir, 'client.db'))
    const insert = db.prepare(
      "INSERT INTO messages(conversation_id,seq,sender_type,data,created) VALUES(?,?,'user',?,0)",
    )
    let count = 0,
      sizeBytes = 0
    function message(body) {
      const data = JSON.stringify({ body })
      insert.run(Buffer.from(cid.replaceAll('-', ''), 'hex'), ++count, data)
      sizeBytes += Buffer.byteLength(data)
    }
    db.exec('BEGIN')
    mkdirSync(join(dir, 'attachments'), { recursive: true })
    for (const [id, type] of items) {
      writeFileSync(join(dir, 'attachments', id), 'hello')
      db.prepare('INSERT INTO attachments VALUES(?,5,0,0)').run(id)
      if (type) message({ type, file_id: id })
    }
    message({ type: 'image', file_id: image })
    for (let n = 0; n < 1025; n++) message({ type: 'text', content: '多字节文字' })
    db.exec('COMMIT')
    db.close()
    return { client: await open(), usage: { count, sizeBytes } }
  }
  const { client: a, usage } = await account(),
    { client: b } = await account()
  const lease = await a.attachments.acquire(held)
  await a.drafts.save(cid, { file_id: draft })
  const queued = await a.messages.send({
    conversationId: cid,
    body: { type: 'text', content: pending },
  })
  const summary = await a.storage.getUsage()
  assert.deepEqual(summary.history, usage)
  assert.deepEqual(summary.attachments.image, { count: 4, sizeBytes: 20 })
  for (const kind of ['video', 'voice', 'file', 'other'])
    assert.deepEqual(summary.attachments[kind], { count: 1, sizeBytes: 5 })
  assert.deepEqual(summary.avatars, { count: 0, sizeBytes: 0 })
  assert.deepEqual(summary.stickers, { count: 0, sizeBytes: 0 })
  await assert.rejects(a.storage.clearAttachments('history'), { code: 'invalid_kind' })
  assert.deepEqual(await a.storage.clearAttachments('image'), { removed: 1, skipped: 3 })
  assert.equal((await a.attachments.getState(image)).status, 'not_downloaded')
  assert.equal((await a.attachments.getState(video)).status, 'downloaded')
  await lease.release()
  assert.deepEqual(await a.storage.clearAttachments('image'), { removed: 1, skipped: 2 })
  assert.equal((await a.storage.getUsage()).attachments.image.count, 2)
  assert.equal((await b.storage.getUsage()).attachments.image.count, 4)
  assert.deepEqual((await a.storage.getUsage()).history, usage)
  assert.deepEqual(await a.storage.clearCache(), { removed: 4, skipped: 2 })
  assert.equal((await a.storage.getUsage()).attachments.image.count, 2)
  assert.deepEqual(await a.drafts.get(cid), { file_id: draft })
  assert.equal((await a.messages.pending())[0].localId, queued.localId)
})

test('过期 ID 不影响同批有效文件，异常长度不进入缓存，签名失效换址重试', async (t) => {
  const { start, contents, downloads } = await filesFixture(t)
  const a = uid(),
    b = uid(),
    bad = uid()
  contents.set(a, { bytes: 'hello', size: 5, once: true })
  contents.set(b, { bytes: 'short', size: 100 })
  const c = await start()
  const results = await Promise.allSettled([a, b, bad].map((id) => c.attachments.get(id)))
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].reason.code, 'size_mismatch')
  assert.equal(results[2].reason.code, 'not_found')
  assert.equal(downloads.filter((id) => id === a).length, 2)
  assert.deepEqual(
    (await c.attachments.getStates([a, b, bad])).map((s) => s.status),
    ['downloaded', 'failed', 'expired'],
  )
  assert.deepEqual(await c.attachments.getUsage(), { count: 1, sizeBytes: 5 })
})

test('传输取消后不保留半个附件', async (t) => {
  const { start, contents } = await filesFixture(t)
  const a = uid()
  contents.set(a, { size: 9, delay: true })
  const c = await start()
  const received = Promise.withResolvers()
  const stop = c.attachments.subscribe(a, (s) => {
    if (s.downloadedBytes) received.resolve()
  })
  const download = c.attachments.download(a).catch((e) => e.code)
  await received.promise
  await c.attachments.cancel(a)
  assert.equal(await download, 'cancelled')
  stop()
  assert.equal((await c.attachments.getState(a)).status, 'not_downloaded')
  assert.equal((await c.attachments.getUsage()).count, 0)
})

for (const remove of [false, true]) {
  test(
    '旧图片原键重试保留说明、引用和原件，重启后' + (remove ? '删除两份暂存' : '投递转换副本'),
    { timeout: 8000 },
    async (t) => {
      const { start, directory, uploads } = await filesFixture(t, { rejectImages: remove ? 2 : 1 })
      const original = join(directory, '旧图片.jpg'),
        source = join(directory, '成品.webp')
      writeFileSync(original, 'original')
      writeFileSync(source, 'converted')
      const conversationId = uid(),
        replyToMessageId = uid()
      let c = await start()
      const status = (value) => waitFor(c, 'message.send_status_changed', (m) => m.status === value)
      const failed = status('failed')
      const row = await c.messages.sendImage({
        conversationId,
        source: original,
        contentType: 'image/jpeg',
        caption: '说明',
        replyToMessageId,
      })
      await failed
      await c.setOnline(false)
      const args = { conversationId, localId: row.localId, clientMessageId: row.clientMessageId }
      await assert.rejects(c.messages.retryImage({ ...args, clientMessageId: uid(), source }), {
        code: 'not_failed',
      })
      await assert.rejects(c.messages.retryImage({ ...args, source: join(directory, '不存在') }))
      assert.equal((await c.messages.pending())[0].sendStatus, 'failed')
      await c.messages.retryImage({ ...args, source })
      await assert.rejects(c.messages.retryImage({ ...args, source }), { code: 'not_failed' })
      rmSync(source)
      await c.close()
      c = await start(false)
      const preview = await c.attachments.acquire(row.attachmentRef)
      assert.equal(readFileSync(new URL(preview.localUri), 'utf8'), 'original')
      await preview.release()
      const done = status(remove ? 'failed' : 'sent')
      await c.setOnline(true)
      assert.equal((await done).localId, row.localId)
      assert.equal(uploads.length, 2)
      const { form, bytes } = uploads[1]
      assert.equal(bytes.toString(), 'converted')
      assert.equal(form.get('image').type, 'image/webp')
      assert.equal(form.get('client_message_id'), row.clientMessageId)
      assert.equal(form.get('reply_to_message_id'), replyToMessageId)
      assert.equal(form.get('caption'), '说明')
      if (remove) await c.messages.deleteFailed(args)
      assert.equal(readFileSync(original, 'utf8'), 'original')
      assert.deepEqual(await c.messages.pending(), [])
      assert.deepEqual(
        readdirSync(directory, { recursive: true }).filter((f) => f.endsWith('.upload')),
        [],
      )
    },
  )
}

test('单独上传后直接打开；离线发送四类附件，重启后保留原内容与幂等键', async (t) => {
  const { start, directory, uploads, downloads } = await filesFixture(t)
  const source = join(directory, '说明.txt')
  writeFileSync(source, 'original bytes')
  let c = await start()
  const file = await c.attachments.upload({ source })
  assert.equal(file.sizeBytes, 14)
  assert.equal((await c.attachments.get(file.fileId)).localUri, file.localUri)
  const cid = uid()
  await c.setOnline(false)
  const items = []
  for (const kind of ['file', 'image', 'video', 'voice'])
    items.push(
      await c.messages.sendAttachment(kind, {
        source,
        conversationId: cid,
        contentType: 'audio/mp4',
        durationMs: 1200,
        caption: '说明',
      }),
    )
  assert.equal(uploads.length, 1)
  writeFileSync(source, 'changed')
  await c.close()
  c = await start(false)
  const sent = Promise.withResolvers()
  const receipts = []
  c.subscribe((e) => {
    if (e.name === 'message.send_status_changed' && e.data.sendStatus === 'sent') {
      receipts.push(e.data)
      if (receipts.length === 4) sent.resolve()
    }
  })
  await c.setOnline(true)
  await sent.promise
  await c.setOnline(false)
  assert.deepEqual(
    receipts.map((r) => r.localId),
    items.map((r) => r.localId),
  )
  assert.deepEqual(
    uploads.slice(1).map((u) => u.field),
    ['file', 'image', 'video', 'voice'],
  )
  for (const [i, u] of uploads.slice(1).entries()) {
    assert.equal(u.path, '/api/client/conversations/' + cid + '/messages/' + u.field + 's')
    assert.equal(u.bytes.toString(), 'original bytes')
    assert.equal(u.form.get('client_message_id'), items[i].client_message_id)
    assert.equal(
      (await c.attachments.getState(u.id)).status,
      u.field === 'image' ? 'not_downloaded' : 'downloaded',
    )
  }
  assert.equal(uploads[2].form.get('caption'), '说明')
  assert.equal(uploads[4].form.get('duration_ms'), '1200')
  assert.equal(downloads.length, 0)
  assert.equal(readFileSync(source, 'utf8'), 'changed')
})

test('多条消息共用同一文件，最后一条引用撤回才失效，新增有效消息可以重新获取', async (t) => {
  const { start, contents, messages, downloads } = await filesFixture(t)
  const fileId = uid(),
    conversationId = uid(),
    sender = { id: uid(), type: 'user' }
  const msg = (seq) => ({
    seq,
    sender,
    conversation_id: conversationId,
    id: uid(),
    body: { type: 'file', file_id: fileId, size_bytes: 5 },
  })
  messages.push(msg(1), msg(2))
  contents.set(fileId, { size: 5, bytes: 'hello' })
  const c = await start()
  const query = { conversationId, refresh: true }
  await c.messages.list(query)
  const local = await c.attachments.get(fileId)
  for (const [index, row] of messages.entries()) {
    row.revoked_at = '2026-12-16T00:00:00Z'
    delete row.body
    await c.messages.list(query)
    assert.equal(
      (await c.attachments.getState(fileId)).status,
      index === 0 ? 'downloaded' : 'expired',
    )
  }
  assert.equal(existsSync(fileURLToPath(local.localUri)), false)
  await assert.rejects(c.attachments.get(fileId), { code: 'attachment_unavailable' })
  assert.equal(downloads.length, 1)
  messages.push(msg(3))
  await c.messages.list(query)
  assert.equal((await c.attachments.get(fileId)).status, 'downloaded')
  assert.equal(downloads.length, 2)
})

test('超过软预算只淘汰可重新获取的旧文件，使用中的附件和过期唯一副本受保护', async (t) => {
  const { start, contents } = await filesFixture(t, { maxCacheBytes: 15 })
  const [a, b, d, e] = [uid(), uid(), uid(), uid()]
  for (const id of [a, b, d, e]) contents.set(id, { size: 5, bytes: 'hello' })
  const c = await start()
  const expired = await c.attachments.get(a)
  contents.delete(a)
  await c.attachments.get(b, { retain: true })
  await c.attachments.get(d)
  const evicted = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (
      e.name === 'attachment.changed' &&
      e.data.fileId === d &&
      e.data.status === 'not_downloaded'
    )
      evicted.resolve()
  })
  await c.attachments.get(e)
  await evicted.promise
  stop()
  assert.equal((await c.attachments.get(a)).localUri, expired.localUri)
  assert.equal(await c.attachments.remove(b), false)
  await c.attachments.release(b)
  assert.equal(await c.attachments.remove(b), true)
})
