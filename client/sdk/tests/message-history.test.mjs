import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group, message } from './fixture.mjs'

test('远端按 ID 定位、稀疏序号双向分页、离线检索游标与附件记录', async (t) => {
  const g = group(),
    user = uid(),
    all = [1, 2, 5, 6, 8, 9, 10].map((n) => ({
      conversation_id: g.id,
      id: uid(),
      seq: n,
      created_at: '2026-01-01T00:00:00Z',
      sender: { type: 'user', id: user },
      body:
        n === 5
          ? { type: 'file', name: '年度合同.pdf', file_id: uid() }
          : { type: 'text', content: '合同 ' + n },
      ...(n === 6 ? { revoked_at: '2026-01-02T00:00:00Z' } : {}),
    }))
  const { start, requests } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/locate')) return { ...body, seq: 5 }
    if (path.endsWith('/messages')) {
      const q = body.conversations[0],
        after = q.after_seq != null,
        rows = all.filter((m) => (after ? m.seq > q.after_seq : m.seq < q.before_seq)),
        messages = after ? rows.slice(0, q.limit) : rows.slice(-q.limit)
      const more = rows.length > messages.length
      return {
        conversations: [
          {
            id: g.id,
            messages,
            page: {
              has_more_before: !after && more,
              has_more_after: after && more,
              next_seq: more ? messages.at(-1).seq : 10,
              through_seq: 10,
            },
          },
        ],
      }
    }
  })
  const c = await start(),
    conversationId = g.id,
    messageId = all[2].id
  const window = await c.messages.locate({ conversationId, messageId, before: 2, after: 2 })
  assert.equal(window.targetIndex, 2)
  assert.deepEqual(
    window.messages.map((m) => m.seq),
    [1, 2, 5, 6, 8],
  )
  assert.equal(window.hasMoreAfter, true)
  const after = await c.messages.list({ conversationId, afterSeq: 8 })
  assert.deepEqual(
    after.messages.map((m) => m.seq),
    [9, 10],
  )
  assert.equal(after.hasMoreAfter, false)
  await assert.rejects(c.messages.list({ conversationId, beforeSeq: 5, afterSeq: 2 }), {
    code: 'invalid_range',
  })
  await c.close()
  const offline = await start(false),
    count = requests.length
  assert.equal(
    (await offline.messages.locate({ conversationId, seq: 5, before: 1, after: 1 })).messages[1].id,
    messageId,
  )
  let cursor = null
  const found = []
  do {
    const page = await offline.messages.search({ keyword: '合同', cursor, limit: 2 })
    found.push(...page.items.map((m) => m.seq))
    cursor = page.nextCursor
  } while (cursor)
  assert.deepEqual(
    found.sort((a, b) => a - b),
    [1, 2, 5, 8, 9, 10],
  )
  assert.equal(
    (await offline.messages.listAttachments({ conversationId, keyword: '年度' })).items[0].id,
    messageId,
  )
  assert.equal(requests.length, count)
})

test('离线定位已缓存锚点且右侧完全缺失，保留左侧窗口并准确标记缺口', async (t) => {
  const g = group(),
    items = [4, 5].map((n) => message(g.id, n))
  const { start, requests } = await fixture(t, ({ path }) => {
    if (path.endsWith('/state')) return { conversations: [g] }
    if (path.endsWith('/messages'))
      return { conversations: [{ id: g.id, messages: items, page: { has_more_before: true } }] }
  })
  const c = await start()
  await c.conversations.list()
  await c.messages.list({ conversationId: g.id, beforeSeq: 6, limit: 2 })
  await c.close()
  const offline = await start(false),
    count = requests.length
  for (const anchor of [{ seq: 5 }, { messageId: items[1].id }]) {
    const result = await offline.messages.locate({ conversationId: g.id, ...anchor, before: 1, after: 2 })
    assert.deepEqual(
      result.messages.map((m) => m.seq),
      [4, 5],
    )
    assert.equal(result.targetIndex, 1)
    assert.equal(result.gap, true)
    assert.equal(result.hasMoreAfter, true)
  }
  await assert.rejects(offline.messages.locate({ conversationId: g.id, seq: 7 }), { code: 'offline' })
  await assert.rejects(offline.messages.list({ conversationId: g.id, afterSeq: 5 }), { code: 'offline' })
  assert.equal(requests.length, count)
})
