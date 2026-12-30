import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '../dist/typescript/index.js'
import { fixture, uid, group, message, waitFor } from './fixture.mjs'

function localHost() {
  let receive
  const commands = []
  const host = async (_, emit) => {
    receive = emit
    return {
      post(frame) {
        commands.push(frame)
      },
      close() {},
    }
  }
  return {
    open: () => createClient({ host, serverId: 'test', serverUrl: 'https://example.test', userId: uid() }),
    commands,
    emit(frame) {
      receive(frame)
    },
    event(name, data) {
      receive({ t: 'event', name, data })
    },
    reply(value, error, execution) {
      receive({ t: 'reply', id: commands.at(-1).id, value, error, execution })
    },
  }
}

test('执行证据区分派发前拦截、内核未执行、明确拒绝和写入回执丢失；同一错误码不代表同一结果', async (t) => {
  const { start, requests } = await fixture(t, ({ path }) => {
    if (path === '/push/preferences') return { statusCode: 403, code: 'forbidden' }
    if (path === '/push/routes/resolve') return { statusCode: 503, code: 'network' }
    if (path.endsWith('/messages/forward')) return { statusCode: 503, code: 'network' }
    if (path === '/push/status') return { statusCode: 503, code: 'network' }
    if (path === '/conversations/groups') return { conversation: { id: 'bad' } }
  })
  const c = await start(false)
  const write = { method: 'PUT', path: '/push/preferences', body: { pause_when_desktop_active: true } }
  await assert.rejects(c.request(write, { signal: AbortSignal.abort() }), {
    code: 'cancelled',
    outcome: 'not_started',
    execution: 'not_started',
    recovery: 'none',
  })
  await assert.rejects(c.request(write), {
    code: 'offline',
    outcome: 'unknown',
    execution: 'not_started',
    recovery: 'retry',
  })
  await assert.rejects(c.request({ method: 'POST', path: '/auth/logout' }), {
    code: 'request_not_allowed',
    execution: 'not_started',
    recovery: 'none',
  })
  assert.equal(requests.length, 0)
  await c.setOnline(true)
  await assert.rejects(c.request(write), { code: 'forbidden', execution: 'rejected', recovery: 'none' })
  await assert.rejects(c.request({ method: 'GET', path: '/push/status' }), {
    code: 'network',
    execution: 'unknown',
    recovery: 'retry',
  })
  await assert.rejects(c.request({ method: 'POST', path: '/push/routes/resolve', body: {} }), {
    code: 'network',
    execution: 'unknown',
    recovery: 'reconcile',
  })
  await assert.rejects(
    c.messages.forward({
      clientForwardId: uid(),
      sourceConversationId: uid(),
      messageIds: [uid()],
      targetConversationIds: [uid()],
    }),
    { execution: 'unknown', recovery: 'retry_with_same_key' },
  )
  await assert.rejects(c.conversations.create({ type: 'group', name: '新群', memberIds: [uid()] }), {
    execution: 'unknown',
    recovery: 'reconcile',
  })
  assert.equal(requests.filter((r) => r.path === '/conversations/groups').length, 1)
  assert.deepEqual(await c.messages.pending(), [])
})

test('文本草稿明确未受理时恢复编辑，保留输入且不产生虚假待核对记录', async (t) => {
  const { start } = await fixture(t, () => ({}))
  const client = await start(false),
    id = uid()
  const editor = await client.drafts.open(id)
  editor.update({ text: '保留输入' })
  await assert.rejects(
    editor.send(editor.current(), (row) => ({ type: 'text', content: row.text }), 'bad'),
    {
      code: 'invalid_id',
      outcome: 'unknown',
      execution: 'not_started',
      recovery: 'none',
    },
  )
  assert.equal(editor.current().pendingReview, undefined)
  assert.equal(editor.current().body.text, '保留输入')
  await editor.close()
  assert.equal((await client.drafts.get(id)).text, '保留输入')
  assert.deepEqual(await client.messages.pending(), [])
})

test('并发请求的执行证据互不污染，未知写入不会自动重放', async (t) => {
  const reached = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { start, requests } = await fixture(t, async ({ path }) => {
    if (path === '/push/preferences') {
      reached.resolve()
      await release.promise
      return { statusCode: 403, code: 'forbidden' }
    }
    if (path === '/push/routes/resolve') return { statusCode: 503, code: 'temporary' }
  })
  const c = await start()
  const first = c.request({ method: 'PUT', path: '/push/preferences', body: {} })
  await reached.promise
  await assert.rejects(c.request({ method: 'POST', path: '/push/routes/resolve', body: {} }), {
    execution: 'unknown',
    recovery: 'reconcile',
  })
  await assert.rejects(c.request({ method: 'GET', path: '/not-allowed' }), { execution: 'not_started' })
  release.resolve()
  await assert.rejects(first, { execution: 'rejected', recovery: 'none' })
  assert.equal(requests.filter((r) => r.path.startsWith('/push/')).length, 2)
})

test('自定义旧宿主没有执行证据时保守核对，不因错误码或无法识别的新值而重发', async () => {
  const h = localHost(),
    c = await h.open()
  try {
    for (const value of [undefined, 'not-a-stage']) {
      const job = c.request({ method: 'POST', path: '/push/routes/resolve', body: {} })
      h.reply(undefined, 'offline', value)
      await assert.rejects(job, { outcome: 'unknown', execution: 'unknown', recovery: 'reconcile' })
    }
    const start = c.start()
    h.reply({})
    await start
    h.event('auth.expired', null)
    await assert.rejects(c.messages.pending(), {
      code: 'unauthorized',
      execution: 'not_started',
      recovery: 'reauthenticate',
    })
  } finally {
    await c.close()
  }
})

test('状态投影保存不可变快照，区分联网开关和连接就绪，定向同步不冒充全量同步', async () => {
  const h = localHost(),
    c = await h.open()
  const initial = c.state.current()
  assert.equal(initial.lifecycle, 'idle')
  assert.equal(initial.online, false)
  assert.ok(Object.isFrozen(initial))
  assert.equal(c.state.current(), initial)
  const changes = []
  const stop = c.state.subscribe((state) => changes.push(state))
  assert.deepEqual(changes, [initial])
  const start = c.start()
  assert.equal(c.state.current().lifecycle, 'starting')
  h.event('connection.changed', 'ready')
  h.reply({})
  await start
  assert.equal(c.state.current().lifecycle, 'active')
  assert.equal(c.state.current().connection, 'ready')
  assert.equal(c.state.current().online, true)
  h.event('sync.completed', { scope: 'targeted', failed: [] })
  assert.equal(c.state.current().lastFullSync, null)
  h.event('sync.completed', { scope: 'all', failed: [{ id: uid(), code: 'network' }] })
  assert.equal(c.state.current().lastFullSync, 'partial')
  h.event('sync.completed', { scope: 'all', failed: [] })
  assert.equal(c.state.current().lastFullSync, 'complete')
  h.event('connection.changed', 'disconnected')
  assert.equal(c.state.current().online, true)
  const off = c.setOnline(false)
  assert.equal(c.state.current().online, false)
  h.reply(null)
  await off
  h.event('connection.changed', 'connecting')
  h.event('connection.changed', 'ready')
  assert.equal(c.state.current().connection, 'offline')
  const on = c.setOnline(true)
  h.reply(null)
  await on
  assert.equal(c.state.current().online, true)
  assert.equal(c.state.current().connection, 'connecting')
  h.event('connection.changed', 'ready')
  const ready = c.state.current()
  h.event('connection.changed', 'ready')
  assert.equal(c.state.current(), ready)
  assert.equal(initial.lifecycle, 'idle')
  const close = c.close()
  assert.equal(c.state.current().lifecycle, 'closing')
  await close
  assert.equal(c.state.current().lifecycle, 'closed')
  assert.equal(changes.at(-1).lifecycle, 'closed')
  stop()
  stop()
  h.event('connection.changed', 'ready')
  assert.equal(c.state.current().online, false)
})

test('并发联网命令按最后一次开关投影，失败的恢复和迟到事件不能覆盖主动离线', async () => {
  const h = localHost(),
    c = await h.open()
  const start = c.start()
  h.reply({})
  await start
  const a = c.setOnline(true),
    old = h.commands.at(-1).id
  const b = c.setOnline(false)
  h.reply(null)
  await b
  h.emit({ t: 'reply', id: old, value: null })
  await a
  const failed = c.setOnline(true)
  h.reply(undefined, 'offline', 'not_started')
  await assert.rejects(failed, { code: 'offline' })
  h.event('connection.changed', 'connecting')
  assert.equal(c.state.current().online, false)
  const on = c.setOnline(true)
  h.event('connection.changed', 'connecting')
  h.event('connection.changed', 'ready')
  h.reply(null)
  await on
  assert.equal(c.state.current().connection, 'ready')
  await c.close()
})

test('状态观察者同步关闭时，旧快照不会倒灌；启动前参数错误仍允许纠正重试', async () => {
  const h = localHost(),
    c = await h.open()
  const first = c.start()
  h.reply(undefined, 'invalid_arguments', 'not_started')
  await assert.rejects(first, { code: 'invalid_arguments' })
  assert.equal(c.state.current().lifecycle, 'idle')
  let closed
  c.state.subscribe((s) => {
    if (s.lifecycle === 'active') closed = c.close()
  })
  const observed = []
  c.state.subscribe((s) => observed.push(s.lifecycle))
  const retry = c.start()
  h.reply({})
  await retry
  await closed
  assert.deepEqual(observed, ['idle', 'starting', 'closing', 'closed'])
})

test('失效、故障、迟到启动回执都不能把旧状态改回活动，注销监听不会影响别的订阅者', async () => {
  for (const terminal of ['expired', 'failed']) {
    const h = localHost(),
      c = await h.open()
    let calls = 0
    const stop = c.state.subscribe(() => calls++)
    stop()
    c.state.subscribe(() => {
      throw Error('观察者异常')
    })
    const start = c.start().catch((e) => e.code)
    if (terminal === 'expired') h.event('auth.expired', null)
    else h.emit({ t: 'fatal', error: 'worker_failure' })
    h.reply({})
    await start
    await c.close()
    assert.equal(c.state.current().lifecycle, terminal)
    assert.equal(c.state.current().online, false)
    assert.equal(calls, 1)
  }
})

test('消息和会话标准字段跨查询与订阅一致，保留历史字段并区分真实已读与离线进度', async (t) => {
  const date = '2026-12-15T18:00:00+08:00',
    replyId = uid()
  const chat = group({ last_read_seq: 2, last_message_at: date, history_visible_from_seq: 3 })
  chat.last_mentioned_seq = 8
  chat.last_choice_seq = 9
  const row = { ...message(chat.id, 10), reply_to_message_id: replyId, sender_name: '甲' }
  const { start } = await fixture(t, ({ path }) => {
    if (path === '/v2/sync/state') return { conversations: [chat], has_more: false }
    if (path === '/v2/sync/messages')
      return {
        conversations: [
          { id: chat.id, messages: [row], page: { has_more_before: false, next_seq: 10, through_seq: 10 } },
        ],
      }
  })
  const c = await start()
  await c.conversations.list()
  const page = await c.messages.list({ conversationId: chat.id })
  await c.setOnline(false)
  await c.conversations.markRead(chat.id, 7)
  const first = Promise.withResolvers()
  const off = c.conversations.watch({}, (rows) => first.resolve(rows[0]), first.reject)
  const seen = await first.promise
  off()
  for (const v of [seen, await c.conversations.get(chat.id), (await c.conversations.list())[0]]) {
    assert.equal(v.historyVisibleFromSeq, 3)
    assert.equal(v.lastMentionedSeq, 8)
    assert.equal(v.lastChoiceSeq, 9)
    assert.equal(v.lastEventSeq, v.last_event_seq)
    assert.equal(v.lastMessageAt, Date.parse(date))
    assert.equal(v.lastReadSeq, 7)
    assert.equal(v.confirmedReadSeq, 2)
    assert.equal(v.last_read_seq, 2)
    assert.equal(v.readPending, true)
  }
  for (const v of [page.messages.at(-1), await c.messages.get(row.id)]) {
    assert.equal(v.replyToMessageId, replyId)
    assert.equal(v.reply_to_message_id, replyId)
    assert.equal(v.senderId, row.sender.id)
    assert.equal(v.senderType, 'user')
    assert.equal(v.revoked, false)
    assert.equal(v.revokedAt, null)
    assert.equal(v.senderName, '甲')
    assert.equal(v.createdAt, Date.parse(row.created_at))
  }
  const pending = waitFor(c, 'message.send_status_changed', (x) => x.status === 'pending')
  const accepted = await c.messages.send({
    conversationId: chat.id,
    body: { type: 'text', content: '回复' },
    replyToMessageId: replyId,
  })
  for (const v of [accepted, await pending, (await c.messages.pending())[0]]) {
    assert.equal(v.replyToMessageId, replyId)
    assert.equal(v.createdAt, null)
    assert.ok(v.localCreatedAt > 0)
  }
})
