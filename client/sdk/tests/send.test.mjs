import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'

const status = (client, expected) =>
  new Promise((resolve) => {
    const stop = client.subscribe((e) => {
      if (e.name === 'message.send_status_changed' && e.data.sendStatus === expected) {
        stop()
        resolve(e.data)
      }
    })
  })

test('异常回执先查原会话，补拉按幂等键确认原消息，不二次发送', async (t) => {
  const cid = uid(),
    mid = uid(),
    calls = []
  let committed
  const { start } = await fixture(t, ({ path, body, userId }) => {
    if (path === '/conversations/' + cid + '/messages') {
      calls.push(body.client_message_id)
      committed = { ...body, id: mid, seq: 1, conversation_id: cid, sender: { type: 'user', id: userId } }
      return { message: { ...committed, client_message_id: uid() } }
    }
    if (path.endsWith('/state'))
      return {
        conversations: [
          { id: cid, type: 'group', history_visible_from_seq: 1, last_message_seq: 1, last_event_seq: 0 },
        ],
      }
    if (path === '/v2/sync/messages')
      return {
        conversations: [
          { id: cid, messages: [committed], page: { has_more_before: false, through_seq: 1, next_seq: 1 } },
        ],
      }
  })
  const c = await start(),
    sent = status(c, 'sent')
  const pending = await c.messages.send({ conversationId: cid, body: { type: 'text', content: '已提交' } })
  const receipt = await sent
  assert.equal(receipt.localId, pending.localId)
  assert.equal(receipt.id, mid)
  assert.deepEqual(calls, [pending.client_message_id])
  assert.deepEqual(await c.messages.pending(), [])
})

test('持续错误的回执有限重试后转失败，后续同会话消息继续，手动重试沿用原键', async (t) => {
  const cid = uid(),
    posts = []
  const { start } = await fixture(t, ({ path, body, userId }) => {
    if (path.endsWith('/state'))
      return {
        conversations: [
          { id: cid, type: 'group', last_message_seq: 0, last_event_seq: 0, history_visible_from_seq: 1 },
        ],
      }
    if (path !== '/conversations/' + cid + '/messages') return
    posts.push(body.client_message_id)
    const msg = {
      ...body,
      id: uid(),
      conversation_id: cid,
      seq: posts.length,
      sender: { id: userId, type: 'user' },
    }
    if (posts.length === 1) msg.id = '无效'
    if (posts.length === 2) msg.seq = 0
    return { message: msg }
  })
  const c = await start(false),
    send = (content) => c.messages.send({ conversationId: cid, body: { type: 'text', content } })
  const a = await send('甲'),
    b = await send('乙'),
    failed = status(c, 'failed'),
    sent = status(c, 'sent')
  await c.setOnline(true)
  const bad = await failed
  assert.equal(bad.localId, a.localId)
  assert.equal(bad.error, 'bad_receipt')
  assert.equal((await sent).localId, b.localId)
  assert.deepEqual(posts, [a.client_message_id, a.client_message_id, b.client_message_id])
  const confirmed = status(c, 'sent')
  await c.messages.retry(a.localId)
  assert.equal((await confirmed).localId, a.localId)
  assert.equal(posts.at(-1), a.client_message_id)
})
test('离线受理后重启恢复，超时重试沿用幂等键，回执和同步只保留一条消息', async (t) => {
  const cid = uid(),
    mid = uid(),
    keys = []
  let saved
  const { start } = await fixture(t, ({ path, body, userId }) => {
    if (path.endsWith('/state'))
      return {
        conversations: [
          {
            id: cid,
            type: 'group',
            history_visible_from_seq: 1,
            last_message_seq: saved ? 1 : 0,
            last_event_seq: 0,
          },
        ],
      }
    if (path === '/v2/sync/messages')
      return {
        conversations: [
          { id: cid, messages: [saved], page: { has_more_before: false, through_seq: 1, next_seq: 1 } },
        ],
      }
    if (path === '/conversations/' + cid + '/messages') {
      keys.push(body.client_message_id)
      saved = {
        id: mid,
        conversation_id: cid,
        seq: 1,
        ...body,
        sender: { type: 'user', id: userId },
        created_at: '2026-12-12T02:03:04Z',
      }
      if (keys.length === 1) return { statusCode: 503 }
      return { message: saved }
    }
  })
  let c = await start()
  await c.conversations.list()
  await c.setOnline(false)
  const pending = await c.messages.send({
    conversationId: cid,
    body: { type: 'text', content: '离线发送' },
  })
  assert.equal(pending.sendStatus, 'pending')
  assert.equal(keys.length, 0)
  await c.close()
  c = await start(false)
  const sent = status(c, 'sent')
  await c.setOnline(true)
  const receipt = await sent
  assert.equal(receipt.localId, pending.localId)
  assert.equal(receipt.id, mid)
  assert.deepEqual(keys, [pending.client_message_id, pending.client_message_id])
  await c.sync([cid])
  const list = await c.messages.list({ conversationId: cid })
  assert.equal(list.messages.length, 1)
  assert.equal(list.messages[0].localId, pending.localId)
})

test(
  '本机删除仅允许同会话同键失败任务，已确认、待发和错误键均保留，重启不恢复',
  { timeout: 6000 },
  async (t) => {
    const cid = uid(),
      posts = []
    const { start } = await fixture(t, ({ path, body, userId }) => {
      if (path.endsWith('/state'))
        return {
          conversations: [
            {
              id: cid,
              type: 'group',
              last_message_seq: 0,
              last_event_seq: 0,
              history_visible_from_seq: 1,
            },
          ],
        }
      if (path !== '/conversations/' + cid + '/messages') return
      posts.push(body.client_message_id)
      if (posts.length === 1) return { statusCode: 400, code: 'invalid_request' }
      return {
        message: {
          ...body,
          id: uid(),
          seq: 1,
          conversation_id: cid,
          sender: { id: userId, type: 'user' },
        },
      }
    })
    const c = await start(false)
    const send = () =>
      c.messages.send({
        conversationId: cid,
        body: { type: 'text', content: '相同内容' },
      })
    const a = await send(),
      b = await send()
    const key = ({ localId, clientMessageId }) => ({
      conversationId: cid,
      localId,
      clientMessageId,
    })
    const remove = (args) => c.messages.deleteFailed(args)
    await assert.rejects(remove(key(a)), { code: 'not_failed' })
    const failed = status(c, 'failed'),
      sent = status(c, 'sent')
    await c.setOnline(true)
    await Promise.all([failed, sent])
    await c.sync([cid])
    await assert.rejects(remove(key(b)), { code: 'not_failed' })
    await assert.rejects(remove({ ...key(a), conversationId: uid() }), {
      code: 'not_failed',
    })
    await assert.rejects(remove({ ...key(a), clientMessageId: uid() }), {
      code: 'not_failed',
    })
    assert.equal((await c.messages.pending()).length, 1)
    const changed = Promise.withResolvers()
    const stop = c.subscribe((e) => {
      if (e.name === 'messages.changed' && e.data.conversationId === cid) changed.resolve()
    })
    await remove(key(a))
    await changed.promise
    stop()
    await assert.rejects(c.messages.retry(a.localId), { code: 'not_failed' })
    await c.close()
    const reopened = await start(false)
    assert.deepEqual(await reopened.messages.pending(), [])
    const page = await reopened.messages.list({
      conversationId: cid,
      localOnly: true,
    })
    assert.deepEqual(
      page.messages.map((m) => m.localId),
      [b.localId],
    )
    assert.deepEqual(posts, [a.clientMessageId, b.clientMessageId])
  },
)

test('同会话高优先级不越过前一条发送，永久失败保留，手动重试不更换 ID', async (t) => {
  const cid = uid(),
    order = []
  const { start } = await fixture(t, ({ path, body, userId }) => {
    if (path === '/conversations/' + cid + '/messages') {
      order.push(body.body.content)
      if (order.length === 1) return { statusCode: 403, code: 'forbidden' }
      return {
        message: {
          ...body,
          id: uid(),
          seq: order.length,
          conversation_id: cid,
          sender: { type: 'user', id: userId },
        },
      }
    }
  })
  const c = await start(false)
  const one = await c.messages.send(
    { conversationId: cid, body: { type: 'text', content: '一' } },
    { priority: 'low' },
  )
  await c.messages.send(
    { conversationId: cid, body: { type: 'text', content: '二' } },
    { priority: 'high' },
  )
  const fail = status(c, 'failed'),
    sent = status(c, 'sent')
  await c.setOnline(true)
  assert.equal((await fail).error, 'forbidden')
  await sent
  assert.deepEqual(order, ['一', '二'])
  const resent = status(c, 'sent')
  await c.messages.retry(one.localId)
  assert.equal((await resent).client_message_id, one.client_message_id)
})
