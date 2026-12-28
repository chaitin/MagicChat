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

test('按版本受理：旧回执不能清掉后续编辑，重启后只有已受理消息', async (t) => {
  const { open, conversationId } = offline(t)
  const c = await open()
  const first = await c.drafts.saveVersion(conversationId, { text: '甲' })
  const newer = await c.drafts.saveVersion(conversationId, { text: '乙' })
  assert.ok(newer.revision > first.revision)
  const send = (text, consumeDraft) =>
    c.messages.send({ conversationId, body: { type: 'text', content: text }, consumeDraft })
  assert.equal((await send('甲', first)).draftConsumed, false)
  assert.deepEqual(await c.drafts.get(conversationId), { text: '乙' })
  assert.equal((await send('乙', newer)).draftConsumed, true)
  await c.close()
  const restored = await open()
  assert.equal(await restored.drafts.get(conversationId), null)
  assert.equal((await restored.messages.pending()).length, 2)
})

test('共享草稿会话：两个视图只提交一份，关闭一个不影响另一个', async (t) => {
  const { open, conversationId } = offline(t)
  const c = await open()
  const [a, b] = await Promise.all([c.drafts.open(conversationId), c.drafts.open(conversationId)])
  const changes = []
  b.watch((s) => changes.push(s))
  a.update({ text: '共享' })
  await a.close()
  assert.equal(b.current().body.text, '共享')
  assert.equal(b.current().dirty, false)
  const row = await b.send(b.current(), (draft) => ({ type: 'text', content: draft.text }))
  assert.equal(row.draftConsumed, true)
  assert.equal(changes.at(-1).body, null)
  await b.close()
})

test('首次读取未返回时编辑并立即关闭，关闭屏障等待编辑器读完再保存', async (t) => {
  const {open,conversationId}=offline(t)
  const c=await open()
  const editor=c.drafts.bind(conversationId)
  editor.update({text:'立即关闭'})
  await Promise.all([editor.ready,c.close()])
  const next=await open()
  assert.deepEqual(await next.drafts.get(conversationId),{text:'立即关闭'})
})

test('未到防抖时间关闭时提交所有会话，旧句柄不可再次编辑', async (t) => {
  const { open, conversationId } = offline(t)
  const c = await open()
  const other = crypto.randomUUID()
  const editor = await c.drafts.open(conversationId, { delayMs: 60000 })
  const sibling = await c.drafts.open(other)
  const input = { text: '未保存', mentions: [{ id: 'one' }] }
  editor.update(input)
  input.mentions[0].id = 'changed'
  sibling.update({ text: '第二条' })
  const closing = c.close()
  assert.throws(() => editor.update(null), { code: 'closed' })
  await assert.rejects(c.drafts.save(other, { text: '不应写入' }), { code: 'closed' })
  await closing
  const restored = await open()
  assert.deepEqual(await restored.drafts.get(conversationId), { text: '未保存', mentions: [{ id: 'one' }] })
  assert.deepEqual(await restored.drafts.get(other), { text: '第二条' })
})

test('旧视图提交、会话外写入和伪造的旧版本都不能清空新编辑', async (t) => {
  const { open, conversationId } = offline(t)
  const c = await open()
  const a = await c.drafts.open(conversationId),
    b = await c.drafts.open(conversationId)
  a.update({ text: '甲' })
  const old = a.current()
  const compose = (draft) => ({ type: 'text', content: draft.text })
  b.update({ text: '乙' })
  await assert.rejects(a.send(old, compose), { code: 'draft_changed' })
  const view = b.current()
  await a.flush()
  await c.drafts.save(conversationId, { text: '其他写入' })
  await assert.rejects(b.send(view, compose), { code: 'draft_changed' })
  assert.deepEqual(await c.messages.pending(), [])
  assert.deepEqual(await c.drafts.get(conversationId), { text: '其他写入' })
  await a.close()
  await b.close()
})

for (const waitFor of ['command', 'reply'])
  test('入队前后均能独立保存下一句，重开和迟到回执不覆盖新编辑：' + waitFor, async (t) => {
    const { open, conversationId: id } = offline(t)
    const gate = Promise.withResolvers(),
      paused = Promise.withResolvers()
    const c = await open((host) => async (target, receive) => {
      let sending
      const channel = await host(target, (frame) => {
        if (waitFor === 'reply' && frame.t === 'reply' && frame.id === sending) {
          paused.resolve()
          void gate.promise.then(() => receive(frame))
        } else receive(frame)
      })
      return {
        ...channel,
        post(frame) {
          if (frame.op === 'messages.sendWithDraft') {
            sending = frame.id
            if (waitFor === 'command') {
              paused.resolve()
              void gate.promise.then(() => channel.post(frame))
              return
            }
          }
          channel.post(frame)
        },
      }
    })
    const editor = await c.drafts.open(id)
    editor.update({ text: '第一句' })
    const sent = editor.send(editor.current(), (draft) => ({ type: 'text', content: draft.text }))
    await paused.promise
    assert.equal(editor.current().submittingDraft.body.text, '第一句')
    editor.update({ text: '第二句' })
    await c.drafts.flushAll()
    const stored = await c.drafts.get(id)
    if (waitFor === 'command')
      assert.deepEqual(stored, { text: '第一句', review: 'text', following: { text: '第二句' } })
    else assert.deepEqual(stored, { text: '第二句' })
    await editor.close()
    const next = await c.drafts.open(id)
    assert.equal(next.current().body.text, '第二句')
    assert.throws(() => editor.update(null), { code: 'closed' })
    next.update({ text: '第三版' })
    await next.flush()
    gate.resolve()
    assert.equal((await sent).draftConsumed, true)
    assert.equal(next.current().body.text, '第三版')
    await c.close()
    const restarted = await open()
    assert.deepEqual(await restarted.drafts.get(id), { text: '第三版' })
    assert.deepEqual(
      (await restarted.messages.pending()).map((m) => m.body.content),
      ['第一句'],
    )
  })

test('入队命令失去回执时关闭，冷启动保留待核对标记和后续文字，不自动提交', async (t) => {
  const { open, conversationId: id } = offline(t)
  const started = Promise.withResolvers()
  const client = await open((host) => async (target, receive) => {
    const channel = await host(target, receive)
    return {
      ...channel,
      post(frame) {
        if (frame.op === 'messages.sendWithDraft') started.resolve()
        else channel.post(frame)
      },
    }
  })
  const a = await client.drafts.open(id)
  a.update({ text: '核对' })
  const sending = a
    .send(a.current(), (body) => ({ type: 'text', content: body.text }))
    .catch((e) => e.outcome)
  await started.promise
  a.update({ text: '下句' })
  await client.close()
  assert.equal(await sending, 'unknown')
  const next = await open(),
    b = await next.drafts.open(id)
  const review = b.current().pendingReview
  assert.equal(review.body.text, '核对')
  assert.equal(b.current().body.text, '下句')
  await assert.rejects(
    b.send(b.current(), () => ({})),
    { code: 'busy' },
  )
  await b.resolveReview(review, true)
  assert.equal(b.current().body.text, '核对\n下句')
  await assert.rejects(b.resolveReview(review, false), { code: 'draft_changed' })
  assert.deepEqual(await next.messages.pending(), [])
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
