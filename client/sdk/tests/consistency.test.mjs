import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture, uid } from './fixture.mjs'

const deferred = () => Promise.withResolvers()

test('已发出的条件查询不能吞掉后到的强制完整查询', async (t) => {
  const id = uid(),
    requested = deferred(),
    release = deferred()
  let queries = 0
  const { start } = await fixture(t, async ({ path, body }) => {
    if (!path.endsWith('/users')) return
    queries++
    const conditional = body.items[0].version !== undefined
    if (conditional) {
      requested.resolve()
      await release.promise
    }
    return {
      users: conditional ? [] : [{ id, version: 3, online: queries > 1 }],
      unchanged: conditional ? [id] : [],
      removed: [],
      deferred: [],
    }
  })
  const c = await start()
  await c.contacts.getUser(id)
  const weak = c.contacts.getUser(id, { refresh: true })
  await requested.promise
  const strong = c.contacts.getUser(id, { full: true })
  await c.presence.get('user', id)
  release.resolve()
  await weak
  assert.equal((await strong).online, undefined)
  assert.equal((await c.presence.get('user', id)).online, true)
  assert.equal(queries, 3)
})

test('应用目录失效通知清除磁盘与内存，迟到的授权资料不能重新写入', async (t) => {
  const id = uid(),
    requested = deferred(),
    release = deferred()
  let allowed = true,
    calls = 0
  const { wss, start } = await fixture(t, async ({ path }) => {
    if (!path.endsWith('/apps')) return
    const row = allowed ? { apps: [{ id, version: 1 }], removed: [] } : { apps: [], removed: [id] }
    if (++calls === 2) {
      requested.resolve()
      await release.promise
    }
    return { ...row, unchanged: [], deferred: [] }
  })
  const opened = once(wss, 'connection')
  let c = await start()
  const [ws] = await opened
  assert.equal((await c.contacts.getApp(id)).id, id)
  const pending = c.contacts.getApp(id, { full: true }).catch((e) => e.code)
  await requested.promise
  allowed = false
  const invalidated = deferred()
  c.subscribe((e) => {
    if (e.name === 'profiles.invalidated' && e.data.scope === 'apps') invalidated.resolve()
  })
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'personal_state',
      event: 'contact.directory.updated',
      payload: { scope: 'apps', app_id: id },
    }),
  )
  await invalidated.promise
  release.resolve()
  assert.equal(await pending, 'stale_profile')
  assert.equal(await c.contacts.getApp(id), null)
  await c.close()
  c = await start(false)
  await assert.rejects(c.contacts.getApp(id), { code: 'offline' })
})

test('迟到的旧历史页不能覆盖新表情和投票，最早可见消息序号大于 1 也能结束翻页', async (t) => {
  const cid = uid(),
    mid = uid(),
    sender = uid(),
    request = deferred(),
    release = deferred()
  let calls = 0
  const { start } = await fixture(t, async ({ path }) => {
    if (path.endsWith('state'))
      return {
        conversations: [
          { id: cid, type: 'group', history_visible_from_seq: 1, last_message_seq: 99, last_event_seq: 0 },
        ],
      }
    const version = ++calls
    const row = {
      id: mid,
      conversation_id: cid,
      seq: 99,
      sender: { id: sender, type: 'user' },
      reaction_version: version,
      reactions: [{ count: version }],
      choice: { response_count: version },
    }
    if (version === 1) {
      request.resolve()
      await release.promise
    }
    return { conversations: [{ id: cid, messages: [row], page: { has_more_before: false } }] }
  })
  let c = await start()
  await c.conversations.list()
  const query = { conversationId: cid, limit: 1, refresh: true }
  const old = c.messages.list(query)
  await request.promise
  const fresh = await c.messages.list(query)
  release.resolve()
  await old
  await c.close()
  c = await start(false)
  const saved = await c.messages.get(mid)
  assert.equal(saved.reaction_version, 2)
  assert.equal(saved.reactions[0].count, 2)
  assert.equal(saved.choice.response_count, 2)
  assert.equal(fresh.hasMoreBefore, false)
  assert.equal((await c.messages.list({ conversationId: cid, limit: 1 })).hasMoreBefore, false)
})
