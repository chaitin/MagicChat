import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'

function hit(conversationId, senderId) {
  return {
    conversation: { id: conversationId, type: 'group', name: '研发', avatar: '' },
    message: {
      id: uid(),
      conversation_id: conversationId,
      seq: 8,
      sender: { type: 'user', id: senderId },
      sender_name: '甲',
      summary: '云端计划',
      body: { type: 'text', content: '云端计划' },
      created_at: new Date().toISOString(),
    },
  }
}
test('云端搜索使用独立范围和转义，保留会话和发送人摘要，不伪造本地命中', async (t) => {
  const conversationId = uid(),
    senderId = uid(),
    item = hit(conversationId, senderId),
    keyword = '计划 &?# +%'
  const from = '2026-12-01T01:00:00+08:00',
    to = '2026-12-03T01:00:00Z'
  const { start, requests } = await fixture(t, () => ({ items: [item] }))
  const c = await start()
  const results = await c.messages.searchCloud({
    keyword: ' ' + keyword + ' ',
    senderId,
    conversationId,
    from,
    to,
  })
  assert.deepEqual(results.items, [item])
  assert.equal(requests[0].path, '/search/messages')
  assert.deepEqual(Object.fromEntries(requests[0].params), {
    keyword,
    sender_id: senderId,
    conversation_id: conversationId,
    from,
    to,
  })
  assert.equal(await c.messages.get(item.message.id), null)
  assert.deepEqual((await c.messages.search({ keyword: '云端计划' })).items, [])
  await assert.rejects(c.messages.searchCloud({ keyword: '林' }), { code: 'invalid_keyword' })
  await assert.rejects(c.messages.searchCloud({ keyword: 'a'.repeat(201) }), { code: 'invalid_keyword' })
  await assert.rejects(c.messages.searchCloud({ keyword, senderId: 'bad' }), { code: 'invalid_id' })
  await assert.rejects(c.messages.searchCloud({ keyword, limit: 20 }), { code: 'invalid_arguments' })
  await c.setOnline(false)
  await assert.rejects(c.messages.searchCloud({ keyword }), { code: 'offline' })
  assert.equal(requests.length, 1)
})

test('云端检索拒绝跨会话、重复和已撤回结果，撤权前发出的查询不能返回旧正文', async (t) => {
  const cid = uid(),
    sender = uid(),
    good = hit(cid, sender),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  let items = []
  const { start } = await fixture(t, async ({ path, params }) => {
    if (path === '/v2/sync/state')
      return { conversations: [{ id: cid, error: { code: 'conversation_unavailable' } }], has_more: false }
    if (params.get('keyword') === '在途') {
      started.resolve()
      await release.promise
    }
    return { items }
  })
  const c = await start()
  for (items of [
    [hit(uid(), sender)],
    [hit(cid, uid())],
    [good, good],
    [{ ...good, message: { ...good.message, revoked_at: new Date().toISOString() } }],
  ]) {
    await assert.rejects(
      c.messages.searchCloud({ conversationId: cid, senderId: sender, keyword: '云端' }),
      { code: 'bad_response' },
    )
  }
  items = [good]
  const pending = c.messages.searchCloud({ keyword: '在途' }).catch((e) => e.code)
  await started.promise
  await c.sync([cid])
  release.resolve()
  assert.equal(await pending, 'stale_response')
})

test('云端文件记录按序号翻页，不下载、不写本地附件索引、不接受本地游标', async (t) => {
  const conversationId = uid(),
    file = (n) => ({
      message_id: uid(),
      file_id: uid(),
      name: '资料' + n + '.pdf',
      seq: n,
      size_bytes: n * 10,
      created_at: new Date().toISOString(),
    })
  const all = [file(8), file(3)]
  const { start, requests } = await fixture(t, ({ params }) =>
    params.get('cursor') === '8'
      ? { attachments: [all[1]], next_cursor: null }
      : { attachments: [all[0]], next_cursor: '8' },
  )
  const c = await start()
  const query = { conversationId, limit: 1 }
  const first = await c.messages.listCloudAttachments(query)
  const second = await c.messages.listCloudAttachments({ ...query, cursor: first.nextCursor })
  assert.deepEqual([...first.items, ...second.items], all)
  assert.equal(second.nextCursor, null)
  assert.equal(await c.messages.get(all[0].message_id), null)
  assert.equal((await c.attachments.getUsage()).count, 0)
  await assert.rejects(c.messages.listCloudAttachments({ ...query, cursor: '5:2' }), {
    code: 'invalid_cursor',
  })
  await assert.rejects(c.messages.listCloudAttachments({ ...query, type: 'image' }), {
    code: 'invalid_arguments',
  })
  await assert.rejects(c.messages.listCloudAttachments({ ...query, cursor: '3' }), { code: 'bad_response' })
  assert.equal(requests.length, 3)
  assert.ok(requests.every((r) => r.path === '/conversations/' + conversationId + '/attachments'))
})
function topic(parent, archived = false) {
  const sender = { type: 'user', id: uid() }
  const source = {
    id: uid(),
    seq: 3,
    summary: '方案 A',
    created_at: new Date().toISOString(),
    sender,
    body: { type: 'text', content: '方案 A' },
  }
  const conversation = {
    id: uid(),
    type: 'topic',
    name: '评审',
    can_send: !archived,
    created_at: source.created_at,
    last_message_seq: 0,
    unread_count: 0,
    topic: {
      archived,
      participating: false,
      parent_conversation_id: parent,
      parent_conversation_type: 'group',
      parent_conversation_name: '研发',
      source_message_id: source.id,
      source_message_seq: source.seq,
      source_sender: sender,
    },
  }
  return {
    conversation,
    parent_conversation: { id: parent, type: 'group', name: '研发' },
    source_message: source,
    can_archive: false,
    can_participate: !archived,
  }
}

test('话题按父会话和状态分页，详情以当前账号权限为准，不写聊天记录、不自动参与', async (t) => {
  const parent = uid(),
    first = topic(parent),
    last = topic(parent, true),
    cursor = 'opaque_A-9'
  const { start, requests } = await fixture(t, ({ path, params }) => {
    if (path === '/conversations/' + parent + '/topics')
      return params.get('cursor') === cursor
        ? { topics: [last.conversation], next_cursor: null }
        : { topics: [first.conversation], next_cursor: cursor }
    if (path === '/conversations/topics/' + first.conversation.id) return first
    if (path === '/conversations/topics/' + last.conversation.id) return last
  })
  const c = await start()
  const one = await c.topics.list({ parentId: parent, limit: 1 })
  assert.equal(one.nextCursor, cursor)
  assert.equal(one.items[0].topic.participating, false)
  const two = await c.topics.list({ parentId: parent, cursor: one.nextCursor, limit: 1 })
  assert.equal(two.nextCursor, null)
  assert.equal(two.items[0].topic.archived, true)
  const detail = await c.topics.get(first.conversation.id)
  assert.equal(detail.canArchive, false)
  assert.equal(detail.canParticipate, true)
  assert.equal(detail.parentConversation.id, parent)
  assert.equal(detail.sourceMessage.id, first.source_message.id)
  first.can_participate = false
  first.can_archive = true
  first.conversation.topic.participating = true
  const current = await c.topics.get(first.conversation.id)
  assert.equal(current.canParticipate, false)
  assert.equal(current.canArchive, true)
  assert.equal((await c.topics.get(last.conversation.id)).canArchive, false)
  assert.equal(await c.messages.get(first.source_message.id), null)
  assert.ok(requests.every((r) => r.method === 'GET'))
  assert.equal(requests[0].params.get('limit'), '1')
  await c.setOnline(false)
  await assert.rejects(c.topics.get(first.conversation.id), { code: 'offline' })
  assert.deepEqual(await c.conversations.list({ parentId: parent }), [])
})

test('错配的父会话、源消息、权限和游标不能被当成有效结果', async (t) => {
  const parent = uid(),
    good = topic(parent),
    id = good.conversation.id
  let reply
  const { start, requests } = await fixture(t, () => reply)
  const c = await start()
  await assert.rejects(c.topics.list({ parentId: parent, status: 'bad' }), { code: 'invalid_status' })
  await assert.rejects(c.topics.list({ parentId: parent, limit: 101 }), { code: 'invalid_range' })
  assert.equal(requests.length, 0)
  for (const bad of [
    { ...good, can_archive: undefined },
    { ...good, parent_conversation: { ...good.parent_conversation, id: uid() } },
    { ...good, source_message: { ...good.source_message, seq: 19 } },
    { ...good, conversation: { ...good.conversation, id: uid() } },
  ]) {
    reply = bad
    await assert.rejects(c.topics.get(id), { code: 'bad_response' })
  }
  reply = { topics: [topic(uid()).conversation], next_cursor: null }
  await assert.rejects(c.topics.list({ parentId: parent }), { code: 'bad_response' })
  reply = { topics: [good.conversation], next_cursor: 'repeated' }
  await assert.rejects(c.topics.list({ parentId: parent, cursor: 'repeated' }), { code: 'bad_response' })
  reply = { statusCode: 403, code: 'forbidden' }
  await assert.rejects(c.topics.get(id), { code: 'forbidden' })
})
