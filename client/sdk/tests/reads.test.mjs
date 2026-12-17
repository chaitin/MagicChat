import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group, waitFor } from './fixture.mjs'

test('已读临时网络失败自动重试，永久拒绝不循环', async (t) => {
  const g = group()
  let count = 0
  const { start } = await fixture(t, ({ path }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/read')) {
      count++
      if (count === 1) return { statusCode: 503, code: 'network' }
      if (count === 2) return { last_read_seq: 7 }
      return { statusCode: 403, code: 'forbidden' }
    }
  })
  const c = await start()
  await c.conversations.list()
  const ok = waitFor(c, 'read.confirmed')
  await c.conversations.markRead(g.id, 7)
  await ok
  const denied = waitFor(c, 'read.failed', (d) => !d.retrying)
  await c.conversations.markRead(g.id, 9)
  await denied
  await c.setOnline(false)
  assert.equal(count, 3)
  const row = await c.conversations.get(g.id)
  assert.equal(row.lastReadSeq, 7)
  assert.equal(row.readPending, false)
})

test('已读离线受理、合并、重启，旧回执不清除新位置，旧状态不能让未读反弹', async (t) => {
  const row = group(),
    first = Promise.withResolvers(),
    release = Promise.withResolvers(),
    posted = []
  const { start } = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [row] }
    if (path.endsWith('/read')) {
      posted.push(body.up_to_seq)
      if (posted.length === 1) {
        first.resolve()
        await release.promise
      }
      return { conversation_id: row.id, last_read_seq: body.up_to_seq }
    }
  })
  let c = await start()
  await c.conversations.list()
  await c.setOnline(false)
  for (const n of [4, 7, 5]) await c.conversations.markRead(row.id, n)
  assert.equal((await c.conversations.get(row.id)).lastReadSeq, 7)
  assert.equal(posted.length, 0)
  await c.close()
  c = await start(false)
  assert.equal((await c.conversations.get(row.id)).unreadCount, 3)
  await c.setOnline(true)
  await first.promise
  await c.conversations.markRead(row.id, 10)
  const done = waitFor(c, 'read.confirmed', (d) => d.upToSeq === 10)
  release.resolve()
  await done
  assert.deepEqual(posted, [7, 10])
  assert.equal((await c.conversations.get(row.id, { refresh: true })).unreadCount, 0)
})

test('旧的已读请求被拒绝不会取消更新的已读任务', async (t) => {
  const g = group(),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers(),
    posted = []
  const { start } = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/read')) {
      posted.push(body.up_to_seq)
      if (posted.length === 1) {
        entered.resolve()
        await release.promise
        return { statusCode: 400, code: 'invalid_request' }
      }
      return { last_read_seq: body.up_to_seq }
    }
  })
  const c = await start()
  await c.conversations.list()
  await c.conversations.markRead(g.id, 6)
  await entered.promise
  await c.conversations.markRead(g.id, 9)
  const ack = waitFor(c, 'read.confirmed', (d) => d.upToSeq === 9)
  const failed = waitFor(c, 'read.failed', (d) => d.retrying === false)
  release.resolve()
  const status = await Promise.race([ack, failed])
  assert.equal(status.upToSeq, 9)
  assert.deepEqual(posted, [6, 9])
  assert.equal((await c.conversations.get(g.id)).lastReadSeq, 9)
})
