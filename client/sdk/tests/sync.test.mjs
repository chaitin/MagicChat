import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'
import { once } from 'node:events'

test('WS 每次立即断开也不会取消独立的 HTTP 状态校准', { timeout: 6500 }, async (t) => {
  const state = group()
  const { start, wss } = await fixture(t, () => ({ conversations: [state] }))
  wss.on('connection', (ws) => ws.close())
  const c = await start()
  await new Promise((resolve) => {
    const stop = c.subscribe((e) => {
      if (e.name === 'sync.completed') {
        stop()
        resolve()
      }
    })
  })
  assert.equal((await c.conversations.get(state.id)).id, state.id)
})

export const group = () => ({
  id: uid(),
  type: 'group',
  last_message_seq: 3,
  last_event_seq: 0,
  last_read_seq: 0,
  history_visible_from_seq: 1,
  pinned: false,
  muted: false,
  hidden: false,
})
export const message = (conversation_id, seq) => ({
  conversation_id,
  id: uid(),
  seq,
  body: { type: 'text', content: String(seq) },
  sender: { id: uid(), type: 'user' },
  created_at: '2026-12-01T00:00:00Z',
})
function page(rows, task) {
  const through = task.through_seq
  const result = rows.filter((x) =>
    task.seqs
      ? task.seqs.includes(x.seq)
      : x.seq > (task.after_seq ?? 0) &&
        x.seq < (task.before_seq ?? Infinity) &&
        x.seq <= (through ?? Infinity),
  )
  return {
    conversations: [
      {
        id: task.id,
        messages: result.slice(-(task.limit ?? 100)),
        page: { has_more_before: false, through_seq: through, next_seq: through },
      },
    ],
  }
}

test('同步事件回查失败不推进进度，重新拉取撤回；撤销会话权限后不能读取旧记录', async (t) => {
  const state = group(),
    rows = [1, 2, 3].map((n) => message(state.id, n))
  let fail = true,
    denied = false
  const seen = []
  const { start } = await fixture(t, ({ path, body }) => {
    const q = body?.conversations[0]
    if (path.endsWith('state'))
      return {
        conversations: [
          denied ? { id: state.id, error: { code: 'conversation_unavailable' } } : state,
        ],
      }
    if (path.endsWith('events')) {
      seen.push(q.after_seq)
      return {
        conversations: [
          {
            id: q.id,
            events: [{ seq: 1, type: 'message.revoked', message_seq: 2 }],
            next_seq: 1,
            through_seq: 1,
          },
        ],
      }
    }
    if (q.seqs && fail) return { statusCode: 503 }
    return page(rows, q)
  })
  let c = await start()
  const arg = { conversationId: state.id }
  const list = await c.messages.list(arg)
  assert.deepEqual(
    list.messages.map((x) => x.seq),
    [1, 2, 3],
  )
  assert.equal(list.gap, false)
  state.last_event_seq = 1
  assert.equal((await c.sync()).failed.length, 1)
  fail = false
  rows[1].revoked_at = '2026-12-02T00:00:00Z'
  assert.deepEqual((await c.sync()).failed, [])
  assert.deepEqual(seen, [0, 0])
  assert.equal((await c.messages.list(arg)).messages[1].body, undefined)
  await c.close()
  c = await start(false)
  assert.equal((await c.messages.list(arg)).messages[1].body, undefined)
  await c.close()
  denied = true
  c = await start()
  await c.sync([state.id])
  await c.close()
  c = await start(false)
  await assert.rejects(c.messages.list(arg), { code: 'offline' })
})

test('真实 WS 帧先到 5，HTTP 补齐 4；未读位置不影响同步，断线后在线状态失效', async (t) => {
  const state = group(),
    rows = [1, 2, 3].map((n) => message(state.id, n))
  const { start, wss, userId } = await fixture(t, ({ path, body }) =>
    path.endsWith('state') ? { conversations: [state] } : page(rows, body.conversations[0]),
  )
  const connected = once(wss, 'connection')
  const c = await start()
  const [ws] = await connected
  const send = (stream, event, payload, extra = {}) =>
    ws.send(JSON.stringify({ v: 2, kind: 'event', stream, event, payload, ...extra }))
  const wait = (name, value) =>
    new Promise((resolve) => {
      const stop = c.subscribe((event) => {
        if (event.name === name && (!value || event.data === value)) {
          stop()
          resolve(event.data)
        }
      })
    })
  await c.messages.list({ conversationId: state.id })
  const sync = wait('sync.completed')
  send('system', 'system.ready', {})
  assert.equal((await sync).scope, 'all')
  const online = wait('presence.changed')
  send('ephemeral', 'user.presence.updated', { user_id: userId, online: true })
  await online
  assert.equal((await c.presence.get('user', userId)).online, true)
  rows.push(message(state.id, 4), message(state.id, 5))
  state.last_message_seq = 5
  const next = wait('sync.completed')
  send('message', 'message.created', { message: rows[4] }, { conversation_id: state.id, seq: 5 })
  assert.equal((await next).scope, 'targeted')
  assert.deepEqual(
    (await c.messages.list({ conversationId: state.id })).messages.map((m) => m.seq),
    [1, 2, 3, 4, 5],
  )
  const disconnected = wait('connection.changed', 'disconnected')
  ws.close()
  await disconnected
  assert.equal((await c.presence.get('user', userId)).online, null)
})

test('meeting card updates synchronize in place and remain ended after reopening offline', async (t) => {
  const state = group()
  const rows = [1, 2, 3].map((n) => message(state.id, n))
  const sessionId = uid()
  rows[1].content_version = 1
  rows[1].body = {
    type: 'card',
    title: '视频会议',
    description: '会议已发起',
    url: `/meetings/${sessionId}`,
    rtc: {
      session_id: sessionId,
      purpose: 'meeting_started',
      version: 1,
      kind: 'meeting',
      media_mode: 'video',
    },
  }
  const { start } = await fixture(t, ({ path, body }) => {
    const request = body?.conversations[0]
    if (path.endsWith('state')) return { conversations: [state] }
    if (path.endsWith('events'))
      return {
        conversations: [
          {
            id: state.id,
            events: [
              {
                seq: 1,
                type: 'message.updated',
                message_id: rows[1].id,
                message_seq: 2,
                revision: 2,
              },
            ],
            next_seq: 1,
            through_seq: 1,
          },
        ],
      }
    return page(rows, request)
  })
  let client = await start()
  const query = { conversationId: state.id }
  const initial = await client.messages.list(query)
  const original = initial.messages[1]
  rows[1].body = {
    ...rows[1].body,
    description: '会议已结束',
    rtc: { ...rows[1].body.rtc, purpose: 'session_ended', version: 2, duration_seconds: 125 },
  }
  rows[1].content_version = 2
  state.last_event_seq = 1
  assert.deepEqual((await client.sync()).failed, [])
  const updated = await client.messages.list({ ...query, refresh: false })
  assert.equal(updated.messages.length, 3)
  assert.equal(updated.messages[1].id, original.id)
  assert.equal(updated.messages[1].localId, original.localId)
  assert.equal(updated.messages[1].seq, original.seq)
  assert.equal(updated.messages[1].body.rtc.purpose, 'session_ended')
  assert.equal(updated.messages[1].body.rtc.duration_seconds, 125)
  assert.equal((await client.conversations.get(state.id)).last_message_seq, 3)
  // An older HTTP page completing after the update cannot reopen the card.
  rows[1].body = original.body
  rows[1].content_version = 1
  const stale = await client.messages.list({ ...query, refresh: true })
  assert.equal(stale.messages[1].body.rtc.purpose, 'session_ended')
  assert.equal(stale.messages[1].body.rtc.duration_seconds, 125)
  await client.close()
  client = await start(false)
  const offline = await client.messages.list(query)
  assert.equal(offline.messages.length, 3)
  assert.equal(offline.messages[1].body.rtc.purpose, 'session_ended')
})

test('generic content versions keep body, summary and previews monotonic independently of reactions', async (t) => {
  const state = group()
  const rows = [1, 2, 3].map((n) => message(state.id, n))
  const { start } = await fixture(t, ({ path, body }) =>
    path.endsWith('state') ? { conversations: [state] } : page(rows, body.conversations[0]),
  )
  let client = await start()
  const query = { conversationId: state.id, refresh: true }
  rows[2] = { ...rows[2], content_version: 4, body: { type: 'text', content: 'current' }, summary: 'current', reaction_version: 1, reactions: [] }
  await client.messages.list(query)
  rows[2] = { ...rows[2], content_version: 2, body: { type: 'text', content: 'stale' }, summary: 'stale', reaction_version: 2, reactions: [] }
  const latest = (await client.messages.list(query)).messages[2]
  assert.equal(latest.body.content, 'current')
  assert.equal(latest.summary, 'current')
  assert.equal(latest.content_version, 4)
  assert.equal(latest.reaction_version, 2)
  assert.equal((await client.conversations.get(state.id)).lastMessage.summary, 'current')
  await client.close()
  client = await start(false)
  assert.equal((await client.messages.list({ conversationId: state.id })).messages[2].content_version, 4)
  await client.setOnline(true)
  rows[2] = { ...rows[2], revoked_at: '2026-12-01T01:00:00Z' }
  const revoked = (await client.messages.list(query)).messages[2]
  assert.equal(revoked.revoked, true)
  assert.equal(revoked.body, undefined)
})
