import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { createClient, readMessageBody } from '../dist/typescript/index.js'
import { runEngine } from '../dist/hosts/runtime.js'
import { uid, group, message, waitFor } from './fixture.mjs'

async function setup(t) {
  const raw = new DatabaseSync(':memory:'),
    userId = uid(),
    chat = group(),
    cid = chat.id,
    fid = uid(),
    who = uid()
  const post = { ...message(cid, 10), body: { type: 'file', file_id: fid, name: '资料', size_bytes: 2 } }
  const reached = Promise.withResolvers(),
    resume = Promise.withResolvers()
  const pause = () => {
    reached.resolve()
    return resume.promise
  }
  let socket
  const files = {
    stage: async () => 2,
    staged: async () => new Blob(['ab']),
    commit: async () => ({ sizeBytes: 2, localUri: 'memory:cached' }),
    stat: async (items) => {
      await pause()
      return items.map(() => ({ sizeBytes: 2, localUri: 'memory:cached' }))
    },
    remove: async () => {},
    discard: async () => {},
    release() {},
  }
  async function request({ path, body }) {
    let data = {}
    if (path.startsWith('/v2/sync/state')) data = { conversations: [chat] }
    else if (path === '/temporary-files') data = { file: { id: fid, size_bytes: 2 } }
    else if (path === '/v2/sync/messages')
      data = {
        conversations: [
          { id: cid, messages: [post], page: { has_more_before: false, next_seq: 10, through_seq: 10 } },
        ],
      }
    else if (path.includes('/reactions/users?'))
      data = { conversation_id: cid, message_id: post.id, text: '赞', users: [{ type: 'user', id: who }] }
    else if (path === '/v2/resolve/users') {
      await pause()
      data = { users: [{ id: who, name: '用户甲', version: 1 }], removed: [], deferred: [], unchanged: [] }
    } else if (path === '/conversations/' + cid + '/messages') {
      await pause()
      data = { message: { ...message(cid, 11), ...body, sender: { id: userId, type: 'user' } } }
    }
    return JSON.stringify({ success: true, data })
  }
  const db = { exec: (q) => raw.exec(q), rows: (q, p) => raw.prepare(q).all(...p), close() {} }
  const c = await createClient({
    userId,
    serverId: 'local',
    serverUrl: 'http://127.0.0.1',
    host: async (_, receive) => {
      const e = await runEngine(
        readFileSync('dist/core.wasm'),
        {
          request,
          db,
          files,
          openSocket(cb) {
            socket = cb
            return () => {}
          },
        },
        receive,
      )
      return { post: e.input, close: e.close }
    },
  })
  t.after(async () => {
    resume.resolve()
    await c.close()
    raw.close()
  })
  await c.start()
  await c.messages.list({ conversationId: cid })
  async function revoke() {
    const done = waitFor(c, 'profiles.invalidated', (d) => d.id === cid)
    socket(
      JSON.stringify({
        v: 2,
        kind: 'event',
        stream: 'personal_state',
        event: 'conversation.removed',
        payload: { conversation_id: cid, access_revoked: true },
      }),
    )
    await done
  }
  return { c, chat, cid, fid, post, revoke, reached: reached.promise, resume: resume.resolve, raw }
}
test('可见起点收缩后，旧回执只结束待发，不恢复正文', async (t) => {
  const { c, cid, chat, reached, resume, raw } = await setup(t)
  const sent = waitFor(c, 'message.send_status_changed', (d) => d.sendStatus === 'sent')
  await c.messages.send({ conversationId: cid, body: { type: 'text', content: '旧消息' } })
  await reached
  Object.assign(chat, { history_visible_from_seq: 12, last_message_seq: 12, last_read_seq: 11 })
  await c.conversations.get(cid, { refresh: true })
  await c.setOnline(false)
  resume()
  const receipt = await sent
  assert.equal(receipt.body, undefined)
  assert.deepEqual(await c.messages.pending(), [])
  assert.equal(receipt.status, 'sent')
  assert.equal(receipt.conversationId, cid)
  assert.equal(receipt.messageId, receipt.id)
  assert.ok(receipt.clientMessageId)
  assert.equal(raw.prepare('SELECT count(*) n FROM messages WHERE seq<12').get().n, 0)
})
for (const file of [true, false])
  test((file ? '本地附件' : '回应名单') + '等待期间撤权不再交付', async (t) => {
    const { c, cid, fid, post, revoke, reached, resume } = await setup(t)
    if (file) await c.attachments.upload({ source: '资料.txt' })
    const pending = file ? c.attachments.get(fid) : c.messages.listReactionUsers(cid, post.id, '赞')
    await reached
    await revoke()
    resume()
    await assert.rejects(pending, { code: file ? 'attachment_unavailable' : 'stale_response' })
  })
test('取消保留型读取不影响普通等待者，不留下无人领取的引用', async (t) => {
  const { c, fid, reached, resume } = await setup(t)
  await c.attachments.upload({ source: '资料.txt' })
  const a = new AbortController(),
    p = c.attachments.get(fid, { retain: true, signal: a.signal })
  await reached
  const y = c.attachments.get(fid)
  a.abort()
  await assert.rejects(p, { code: 'cancelled' })
  resume()
  assert.equal((await y).status, 'downloaded')
  assert.equal((await c.attachments.clearCache()).removed, 1)
})
test('附件句柄独立释放，旧 API 不能释放其他持有者', async (t) => {
  const { c, fid, resume } = await setup(t)
  resume()
  await c.attachments.upload({ source: '资料.txt' })
  const [a, b] = await Promise.all([c.attachments.acquire(fid), c.attachments.acquire(fid)])
  await Promise.all([a.release(), a.release(), c.attachments.release(fid)])
  assert.equal(await c.attachments.remove(fid), false)
  await b.release()
  assert.equal(await c.attachments.remove(fid), true)
})
test('显式空批次不联网；已取消的写入和已提交的等待取消可以区分', async (t) => {
  const { c, cid, reached, resume } = await setup(t)
  const input = { conversationId: cid, body: { type: 'text', content: '单次受理' } }
  await assert.rejects(c.messages.send(input, { signal: AbortSignal.abort() }), {
    category: 'cancelled',
    outcome: 'not_started',
  })
  const event = waitFor(c, 'message.send_status_changed', (d) => d.status === 'pending')
  const ctrl = new AbortController(),
    p = c.messages.send(input, { signal: ctrl.signal })
  ctrl.abort()
  await assert.rejects(p, {
    category: 'cancelled',
    outcome: 'unknown',
    execution: 'unknown',
    recovery: 'reconcile',
  })
  const accepted = await event
  await reached
  const [item] = await c.messages.pending()
  assert.equal(accepted.clientMessageId, item.clientMessageId)
  assert.equal(item.conversationId, cid)
  assert.deepEqual(readMessageBody(item.body), input.body)
  const custom = { type: 'custom', file_id: '保留原样' }
  assert.deepEqual(readMessageBody(custom), { type: 'unknown', raw: custom })
  await c.setOnline(false)
  resume()
  assert.deepEqual(await c.sync({ conversationIds: [] }), { failed: [] })
  await assert.rejects(c.sync([]), { code: 'offline' })
})
