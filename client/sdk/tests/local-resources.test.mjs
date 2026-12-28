import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createClient } from '../dist/typescript/index.js'
import { desktopHost, desktopResources } from '../dist/hosts/desktop.js'
import { text } from 'node:stream/consumers'

function offline(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-local-draft-'))
  const userId = crypto.randomUUID()
  const conversationId = crypto.randomUUID()
  const clients = []
  t.after(async () => {
    for (const client of clients) await client.close()
    rmSync(directory, { recursive: true, force: true })
  })
  async function open(wrap = (host) => host) {
    const client = await createClient({
      serverId: 'test',
      serverUrl: 'http://127.0.0.1',
      userId,
      online: false,
      host: wrap(desktopHost({ directory, session: { token: 'test' } })),
    })
    clients.push(client)
    await client.start()
    return client
  }
  return { directory, conversationId, open }
}

test('待发资源来自 SDK 持久化副本，重启、重复释放、清缓存均不影响另一个持有者或原任务', async (t) => {
  const { open, directory, conversationId } = offline(t)
  const source = join(directory, 'local.png')
  writeFileSync(source, 'source')
  const client = await open()
  const row = await client.messages.sendImage({ conversationId, source, contentType: 'image/png' })
  assert.deepEqual(row.attachmentRef, { type: 'pending', localId: row.localId })
  assert.equal(row.parsedBody.type, 'image')
  assert.equal(row.parsedBody.sizeBytes, 6)
  assert.equal(row.seq, undefined)
  rmSync(source)
  await client.close()
  const next = await open()
  const [pending] = await next.messages.pending()
  assert.deepEqual(pending.parsedBody, row.parsedBody)
  const [a, b] = await Promise.all([
    next.attachments.acquire(pending.attachmentRef),
    next.attachments.acquire(row.attachmentRef),
  ])
  assert.equal(a.localUri, b.localUri)
  assert.ok(!a.localUri.endsWith('.upload'))
  await a.release()
  await a.release()
  await next.storage.clearCache()
  assert.equal(readFileSync(new URL(b.localUri), 'utf8'), 'source')
  await b.release()
  assert.equal(existsSync(new URL(b.localUri)), false)
  const text = await next.messages.send({ conversationId, body: { type: 'text', content: '无附件' } })
  await assert.rejects(next.attachments.acquire({ type: 'pending', localId: text.localId }), {
    code: 'attachment_unavailable',
  })
  const c = await next.attachments.acquire(row.attachmentRef)
  assert.equal(readFileSync(new URL(c.localUri), 'utf8'), 'source')
  await c.release()
})

test('桌面只允许当前未释放句柄，Range 包含末字节，导出不覆盖已有文件', async (t) => {
  const { open, conversationId, directory } = offline(t)
  const client = await open()
  const source = join(directory, 'range.mp4'),
    dest = join(directory, 'export.mp4')
  writeFileSync(source, '0123456789')
  const row = await client.messages.sendVideo({ conversationId, source })
  const handle = await client.attachments.acquire(row.attachmentRef)
  await assert.rejects(desktopResources.openStream({ ...handle }), { code: 'closed' })
  handle.localUri = 'file:///invalid'
  const range = await desktopResources.openStream(handle, { start: 4, end: 6 })
  assert.equal(range.contentLength, 3)
  assert.equal(await text(range.stream), '456')
  await assert.rejects(desktopResources.openStream(handle, { start: 10 }), { code: 'invalid_range' })
  assert.deepEqual(await desktopResources.exportTo(handle, dest), { sizeBytes: 10 })
  assert.equal(readFileSync(dest, 'utf8'), '0123456789')
  await assert.rejects(desktopResources.exportTo(handle, dest), { code: 'EEXIST' })
  await handle.release()
  await assert.rejects(desktopResources.openStream(handle), { code: 'closed' })
  const late = await client.attachments.acquire(row.attachmentRef)
  await client.close()
  await assert.rejects(desktopResources.openStream(late), { code: 'closed' })
})
