import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, group, message, waitFor } from './fixture.mjs'

const denied = (id) => ({ id, error: { code: 'conversation_unavailable', retryable: false } })
const page = (chat, items, more = true) => ({
  conversations: [{ id: chat.id, messages: items, page: { has_more_before: more } }],
})

test('定向校准只重试被延期的会话', async (t) => {
  const a = group({ last_message_seq: 0 }),
    b = group({ last_message_seq: 0 }),
    batches = []
  const { start } = await fixture(t, ({ path, params }) => {
    if (path.endsWith('/state')) {
      const ids = params.get('ids')
      if (!ids) return { conversations: [] }
      batches.push(ids)
      return { conversations: ids === b.id ? [b] : [a, { id: b.id, deferred: true }] }
    }
  })
  const c = await start()
  await c.sync([a.id, b.id])
  assert.deepEqual(batches, [a.id + ',' + b.id, b.id])
})

for (const mode of ['后台补拉', '定位右侧', '延期混排']) {
  test(mode + '：收到明确撤权后离线重启也不返回正文或搜索结果', { timeout: 5000 }, async (t) => {
    const g = group(),
      deferred = group(),
      other = group(),
      item = message(g.id, 5)
    let lost = false
    const { start } = await fixture(t, ({ path, params }) => {
      if (lost && mode === '延期混排' && params.get('ids') === deferred.id)
        return { conversations: [{ id: deferred.id, deferred: true }] }
      if (path.endsWith('/state'))
        return { conversations: lost ? [{ id: deferred.id, deferred: true }, denied(g.id), other] : [g] }
      return lost ? { conversations: [denied(g.id)] } : page(g, [item])
    })
    const c = await start(),
      conversationId = g.id
    await c.messages.list({ conversationId, beforeSeq: 6, limit: 1 })
    lost = true
    if (mode === '后台补拉') {
      const failure = waitFor(c, 'sync.failed', (d) => d.code === 'conversation_unavailable')
      assert.equal((await c.messages.list({ conversationId })).gap, true)
      await failure
    } else if (mode === '定位右侧') {
      await assert.rejects(c.messages.locate({ conversationId, seq: 5, before: 0, after: 1 }), {
        code: 'conversation_unavailable',
      })
    } else {
      await assert.rejects(c.sync([deferred.id, g.id, other.id]), { code: 'deferred' })
    }
    await c.setOnline(false)
    if (mode === '延期混排') assert.equal((await c.conversations.get(other.id))?.id, other.id)
    const check = async (client) => {
      assert.equal(await client.conversations.get(g.id), null)
      assert.equal(await client.messages.get(item.id), null)
      assert.deepEqual((await client.messages.search({ keyword: '测试记录' })).items, [])
    }
    await check(c)
    await c.close()
    await check(await start(false))
  })
}

for (const mode of ['定位后重启', '向前翻页', '向后翻页']) {
  test(mode + '：从未加载最新页，普通同步仍能处理早期撤回且不下载全量历史', async (t) => {
    const chat = group({ last_message_seq: 10000 }),
      cid = chat.id,
      old = message(cid, 5)
    let changed = false,
      events = 0
    const starts = []
    const { start } = await fixture(t, ({ path, body }) => {
      if (path.endsWith('/state')) return { conversations: [chat] }
      const q = body.conversations[0]
      if (path.endsWith('/events')) {
        events++
        return {
          conversations: [
            {
              id: cid,
              events: [{ seq: 1, type: 'message.revoked', message_seq: 5 }],
              next_seq: 1,
              through_seq: 1,
            },
          ],
        }
      }
      if (q.seqs) return page(chat, [{ ...old, revoked_at: '2026-12-16T00:00:00Z' }])
      if (q.before_seq) return page(chat, [old])
      if (changed) starts.push(q.after_seq)
      return {
        conversations: [
          {
            id: cid,
            messages: changed ? [] : [old],
            page: { next_seq: changed ? chat.last_message_seq : 5, through_seq: chat.last_message_seq },
          },
        ],
      }
    })
    let c = await start()
    const arg = { conversationId: cid, limit: 1 }
    if (mode === '定位后重启') {
      await c.messages.locate({ conversationId: cid, seq: 5, before: 0, after: 0 })
      await c.close()
      c = await start()
    } else await c.messages.list({ ...arg, ...(mode === '向前翻页' ? { beforeSeq: 6 } : { afterSeq: 4 }) })
    assert.ok((await c.messages.get(old.id)).body)
    changed = true
    chat.last_event_seq = 1
    assert.deepEqual((await c.sync()).failed, [])
    assert.equal(events, 1)
    assert.equal((await c.messages.get(old.id)).body, undefined)
    assert.equal((await c.messages.search({ keyword: '测试记录' })).items.length, 0)
    assert.ok(starts.every((n) => n >= chat.last_message_seq - 30))
  })
}
