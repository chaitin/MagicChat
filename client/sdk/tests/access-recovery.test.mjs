import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group, message, waitFor } from './fixture.mjs'

import { once } from 'node:events'

function revoked(ws, gid) {
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'personal_state',
      event: 'conversation.removed',
      payload: { conversation_id: gid, access_revoked: true },
    }),
  )
}

test('收到明确撤权后立即断网，群和话题的消息、检索和离线重启均不可见', async (t) => {
  const g = group(),
    source = message(g.id, 10),
    other = group()
  const topic = group({
    type: 'topic',
    participating: true,
    archived: false,
    parent_conversation_id: g.id,
    source_message_id: source.id,
    source_message_seq: source.seq,
  })
  const records = [source, message(topic.id, 10), message(other.id, 10)]
  let denied = false
  const { start, wss } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/state'))
      return denied ? { statusCode: 503, code: 'network' } : { conversations: [g, other, topic] }
    if (path.endsWith('/messages')) {
      const { id } = body.conversations[0]
      return {
        conversations: [
          {
            id,
            messages: records.filter((m) => m.conversation_id === id),
            page: { has_more_before: false },
          },
        ],
      }
    }
  })
  const opened = once(wss, 'connection'),
    c = await start(),
    [ws] = await opened
  await c.conversations.list()
  for (const item of records) await c.messages.list({ conversationId: item.conversation_id, refresh: true })
  assert.equal((await c.messages.search({ keyword: '测试记录' })).items.length, 3)
  const invalid = waitFor(c, 'profiles.invalidated', (d) => d.id === g.id)
  const lost = waitFor(c, 'members.revoked', (d) => d.groupId === g.id)
  denied = true
  revoked(ws, g.id)
  await lost
  await c.setOnline(false)
  const immediate = await c.messages.get(source.id)
  await invalid
  const check = async (client) => {
    assert.equal(await client.conversations.get(g.id), null)
    assert.equal(await client.conversations.get(topic.id), null)
    assert.equal(await client.messages.get(source.id), null)
    assert.equal(await client.messages.get(records[1].id), null)
    assert.deepEqual(
      (await client.messages.search({ keyword: '测试记录' })).items.map((m) => m.id),
      [records[2].id],
    )
    await assert.rejects(client.messages.list({ conversationId: g.id }), (e) =>
      ['offline', 'conversation_unavailable'].includes(e.code),
    )
  }
  await check(c)
  await c.close()
  await check(await start(false))
  assert.equal(immediate, null)
})

test('离线错过通知后，目录或群资料明确确认失权也会隔离聊天记录', async (t) => {
  for (const via of ['directory', 'profile']) {
    const g = group(),
      m = message(g.id, 10)
    let joined = true
    const { start } = await fixture(t, ({ path }) => {
      if (path.endsWith('/state')) return { conversations: [g] }
      if (path.endsWith('/messages'))
        return { conversations: [{ id: g.id, messages: [m], page: { has_more_before: false } }] }
      if (path.endsWith('/contacts'))
        return {
          user_ids: [],
          app_ids: [],
          owned_app_ids: [],
          joined_group_ids: joined ? [g.id] : [],
          public_group_ids: [g.id],
        }
      if (path.endsWith('/groups'))
        return {
          groups: [{ id: g.id, visibility: 'public', name: '公开群', version: 2 }],
          removed: [],
          unchanged: [],
          deferred: [],
        }
    })
    const c = await start()
    await c.contacts.refresh()
    await c.messages.list({ conversationId: g.id })
    joined = false
    if (via === 'directory') await c.contacts.refresh()
    else await c.contacts.getGroup(g.id, { refresh: true })
    await c.setOnline(false)
    assert.equal(await c.messages.get(m.id), null)
    assert.equal(await c.conversations.get(g.id), null)
    await c.close()
    const local = await start(false)
    assert.equal((await local.messages.search({ keyword: '测试记录' })).items.length, 0)
    assert.equal((await local.contacts.getSummary()).publicGroupCount, 1)
  }
})
test('旧会话状态查询在撤权后返回，不能恢复旧会话；后续授权可以重新进入', async (t) => {
  const g = group(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  let hits = 0,
    denied = false
  const { start, wss } = await fixture(t, async ({ path }) => {
    if (path.endsWith('/state')) {
      if (++hits === 2) {
        started.resolve()
        await release.promise
        return { conversations: [g] }
      }
      if (denied) return { statusCode: 503, code: 'network' }
      return { conversations: [g] }
    }
  })
  const opened = once(wss, 'connection'),
    c = await start(),
    [ws] = await opened
  await c.conversations.list()
  const old = c.conversations.get(g.id, { refresh: true }).catch((e) => e.code)
  await started.promise
  const invalid = waitFor(c, 'profiles.invalidated', (d) => d.id === g.id)
  denied = true
  revoked(ws, g.id)
  await invalid
  await c.setOnline(false)
  release.resolve()
  const result = await old
  assert.ok(result === null || result === 'stale_response' || result === 'offline')
  assert.equal(await c.conversations.get(g.id), null)
  denied = false
  await c.setOnline(true)
  assert.equal((await c.conversations.get(g.id, { refresh: true })).id, g.id)
})
