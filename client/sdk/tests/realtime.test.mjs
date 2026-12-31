import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture, uid } from './fixture.mjs'

function wait(c, name, filter = () => true) {
  const d = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (e.name === name && filter(e.data)) {
      stop()
      d.resolve(e.data)
    }
  })
  return d.promise
}
const push = (ws, stream, event, payload, fields = {}) =>
  ws.send(JSON.stringify({ v: 2, kind: 'event', stream, event, payload, ...fields }))
const ready = (ws) => push(ws, 'system', 'system.ready', {})
const ack = (ws, id, code) =>
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'response',
      reply_to: id,
      ok: !code,
      ...(code ? { error: { code } } : { payload: {} }),
    }),
  )
const state = (peer, fields = {}) => ({
  id: uid(),
  type: 'direct',
  entity: { type: 'user', id: peer },
  version: 1,
  last_message_seq: 0,
  last_event_seq: 0,
  last_read_seq: 0,
  history_visible_from_seq: 1,
  pinned: false,
  muted: false,
  hidden: false,
  ...fields,
})
async function setup(t, handle) {
  const peer = uid(),
    chat = state(peer),
    group = state(peer, { type: 'group' }),
    app = state(peer, { type: 'app', entity: { type: 'app', id: uid() } }),
    rows = [chat, group, app]
  const f = await fixture(t, async (req) => {
    const value = await handle?.(req, rows)
    if (value !== undefined) return value
    if (req.path.endsWith('/state'))
      return {
        conversations: rows.filter(
          (r) => !req.params.has('ids') || req.params.get('ids').split(',').includes(r.id),
        ),
        has_more: false,
      }
    if (req.path.endsWith('/messages')) {
      const q = req.body.conversations[0]
      return {
        conversations: [
          {
            id: q.id,
            messages: [],
            page: { next_seq: q.through_seq, through_seq: q.through_seq, has_more_before: false },
          },
        ],
      }
    }
  })
  const opened = once(f.wss, 'connection'),
    c = await f.start(),
    [ws] = await opened
  const sync = wait(c, 'sync.completed')
  ready(ws)
  await sync
  return { ...f, c, ws, chat, peer, group, app, rows }
}
const status = (ws, chat, sender, label) =>
  push(
    ws,
    'ephemeral',
    'conversation.status',
    { conversation_id: chat.id, status: label, sender },
    { conversation_id: chat.id },
  )

test('设备前台与网络分开：慢上报期间只保留最后状态，关闭会话时释放前台', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    sent = []
  const { c, chat, ws } = await setup(t, async (req) => {
    if (!req.path.endsWith('/push/presence')) return
    assert.equal(req.method, 'PUT')
    assert.equal(req.body.platform, 'desktop')
    sent.push(req.body.foreground)
    if (sent.length === 1) {
      started.resolve()
      await release.promise
    }
    return { foreground: req.body.foreground }
  })
  assert.deepEqual(sent, [])
  await c.device.setForeground(true)
  await started.promise
  await c.device.setForeground(false)
  await c.device.setForeground(true)
  await c.device.setForeground(false)
  assert.deepEqual(sent, [true])
  const off = wait(c, 'device.reported', (v) => !v.foreground)
  release.resolve()
  await off
  assert.deepEqual(sent, [true, false])
  assert.equal(ws.readyState, 1)
  await assert.rejects(c.typing.start(chat.id, '编辑中'), { code: 'realtime_unavailable' })
  const on = wait(c, 'device.reported', (v) => v.foreground)
  await c.device.setForeground(true)
  await on
  await c.close()
  assert.deepEqual(sent, [true, false, true, false])
})

test('重复设置网络状态不清空输入和在线状态，主动重连才换连接', async (t) => {
  const { c, chat, peer, ws, wss } = await setup(t)
  const sender = { type: 'user', id: peer }
  const observed = wait(c, 'typing.changed', (v) => v.status === '编辑中')
  const online = wait(c, 'presence.changed', (v) => v.online === true)
  status(ws, chat, sender, '编辑中')
  push(ws, 'ephemeral', 'user.presence.updated', { user_id: peer, online: true })
  await Promise.all([observed, online])
  const states = []
  c.subscribe((e) => {
    if (e.name === 'connection.changed') states.push(e.data)
  })
  await Promise.all([c.setOnline(true), c.setOnline(true)])
  assert.equal((await c.typing.get(chat.id))?.status, '编辑中')
  assert.equal((await c.presence.get('user', peer)).online, true)
  assert.deepEqual(states, [])
  const next = once(wss, 'connection'),
    connected = wait(c, 'connection.changed', (s) => s === 'ready')
  await c.reconnect()
  const [socket] = await next
  ready(socket)
  await connected
  assert.equal(await c.typing.get(chat.id), null)
  assert.equal((await c.presence.get('user', peer)).online, null)
  const offline = wait(c, 'connection.changed', (s) => s === 'offline')
  await c.setOnline(false)
  await offline
  await c.setOnline(false)
  await assert.rejects(c.reconnect(), { code: 'offline' })
  assert.deepEqual(states, ['connecting', 'ready', 'offline'])
})

test('断线立即停止输入并取消前台，重连只重新上报设备状态', async (t) => {
  const { c, chat, ws, wss } = await setup(t)
  const first = wait(c, 'device.reported', (v) => v.foreground)
  await c.device.setForeground(true)
  await first
  const sent = once(ws, 'message')
  const start = c.typing.start(chat.id, '编辑中').catch((e) => e.code)
  await sent
  const off = wait(c, 'device.reported', (v) => !v.foreground),
    next = once(wss, 'connection')
  ws.close()
  await off
  assert.equal(await start, 'cancelled')
  const [again] = await next
  const on = wait(c, 'device.reported', (v) => v.foreground)
  ready(again)
  await on
  await c.device.setForeground(false)
})

test('未收到响应的状态请求超时，错配回复不能确认本次请求', { timeout: 6500 }, async (t) => {
  const { c, ws, chat } = await setup(t)
  ws.on('message', () => ack(ws, 'different'))
  // WS 操作委托给后台，状态回执超时不能被看作未执行。
  await assert.rejects(c.typing.start(chat.id, '编辑中'), { code: 'timeout', execution: 'unknown' })
})

function incoming(ws, cid, seq, sender, body, fields = {}, extra = {}) {
  const message = {
    id: uid(),
    conversation_id: cid,
    seq,
    sender,
    body,
    created_at: new Date().toISOString(),
    ...fields,
  }
  push(ws, 'message', 'message.created', { message, ...extra }, { conversation_id: cid, seq })
  return message
}

test(
  'UI notifications use the server summary without expanding or detecting mentions',
  { timeout: 5000 },
  async (t) => {
    const { c, ws, group, app, userId } = await setup(t)
    for (const summary of [
      'Literal {(@user/all)}',
      `Literal {(@user/${userId})}`,
      `Literal {{@app/${app.entity.id}}}`,
    ]) {
      const next = wait(c, 'notification.incoming', (event) => event.conversationId === group.id)
      const m = incoming(
        ws,
        group.id,
        ++group.last_message_seq,
        app.entity,
        {
          type: 'ui',
          version: 1,
          blocks: [{ type: 'text', text: 'Body content differs from the server summary' }],
        },
        { summary },
      )
      const notification = await next
      assert.equal(notification.messageId, m.id)
      assert.equal(notification.summary, summary)
      assert.equal(notification.mentioned, false)
      assert.equal((await c.messages.get(m.id)).summary, summary)
    }
  },
)

test('只提醒已落盘的新消息，不依赖前台页面；保留本人、重复、系统、撤回和免打扰筛选', async (t) => {
  const { c, ws, peer, userId, chat } = await setup(t, ({ path, body }) => {
    if (path.endsWith('/users'))
      return {
        users: body.items.map((item) => ({
          id: item.id,
          version: 1,
          name: item.id === peer ? '林原名' : '我',
          ...(item.id === peer ? { nickname: '小林', avatar: '/peer.webp', phone: '123' } : {}),
        })),
        deferred: [],
        unchanged: [],
        removed: [],
      }
  })
  const sender = { id: peer, type: 'user' }
  await c.contacts.getUsers([peer, userId])
  const notices = []
  const stop = c.notifications.subscribe((n) => notices.push(n))
  const send = async (who, body, fields, extra) => {
    const next = wait(c, 'messages.changed', (e) => e.conversationId === chat.id)
    const seq = ++chat.last_message_seq
    const m = incoming(ws, chat.id, seq, who, body, fields, extra)
    await next
    await c.typing.get(chat.id)
    return m
  }
  const text = { type: 'text', content: '  你好  {(@user/' + userId + ')}   {(@user/all)} ' }
  const first = await send(sender, text)
  assert.equal((await c.messages.get(first.id)).id, first.id)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].sender, '小林')
  assert.deepEqual(notices[0].senderProfile, {
    id: peer,
    type: 'user',
    name: '林原名',
    nickname: '小林',
    avatar: '/peer.webp',
  })
  assert.equal(notices[0].summary, '你好 @我 @所有人')
  assert.equal(notices[0].mentioned, true)
  const dup = wait(c, 'messages.changed', (e) => e.ids.includes(first.id))
  push(
    ws,
    'message',
    'message.created',
    { message: first },
    { conversation_id: chat.id, seq: first.seq },
  )
  await dup
  await send({ id: userId, type: 'user' }, text)
  await send({ type: 'system' }, { type: 'system_event' })
  await send(sender, { type: 'revoked' }, { revoked_at: '2026-12-16T00:00:00Z' })
  await send(sender, text, {}, { notification_muted: true })
  await c.notifications.setEnabled(false)
  await send(sender, text)
  assert.equal(notices.length, 1)
  await c.notifications.setEnabled(true)
  await c.device.setForeground(true)
  const foregroundMessage = await send(sender, text)
  assert.equal(notices[1].messageId, foregroundMessage.id)
  assert.equal(notices[1].conversationId, chat.id)
  await c.device.setForeground(false)
  await send(sender, { type: 'file', name: '方案.pdf' })
  assert.equal(notices[2].summary, '[文件] 方案.pdf')
  await c.device.setForeground(true)
  await send(sender, { type: 'image', caption: '照片' })
  assert.equal(notices[3].summary, '[图片] 照片')
  chat.muted = true
  await c.conversations.get(chat.id, { refresh: true })
  await send(sender, text)
  assert.equal(notices.length, 4)
  stop()
})

test('隐藏后第一条实时消息按最新可见性提醒，仍隐藏、已读和免打扰都不提醒', async (t) => {
  for (const mode of ['可见', '仍隐藏', '免打扰', '已读']) {
    let first = true
    const { c, ws, chat, peer } = await setup(t, ({ path }, rows) => {
      if (first && path.endsWith('/state')) {
        first = false
        rows[0].hidden = true
      }
    })
    const notices = []
    c.notifications.subscribe((v) => notices.push(v.messageId))
    assert.equal((await c.conversations.get(chat.id)).hidden, true)
    Object.assign(chat, {
      hidden: mode === '仍隐藏',
      muted: mode === '免打扰',
      last_message_seq: 1,
      last_read_seq: mode === '已读' || mode === '仍隐藏' ? 1 : 0,
    })
    const next = wait(c, 'sync.completed')
    const msg = incoming(
      ws,
      chat.id,
      1,
      { type: 'user', id: peer },
      { type: 'text', content: '第一条' },
    )
    await next
    assert.equal((await c.messages.get(msg.id)).id, msg.id)
    assert.deepEqual(notices, mode === '可见' ? [msg.id] : [], mode)
    const duplicate = wait(c, 'sync.completed')
    push(ws, 'message', 'message.created', { message: msg }, { conversation_id: chat.id, seq: 1 })
    await duplicate
    assert.equal(notices.length, mode === '可见' ? 1 : 0)
    await c.close()
  }
})
test('隐藏会话校准失败时消息照常落盘，不泄露正文，之后补拉也不重复提醒', async (t) => {
  let init = true,
    failOnce = true
  const { c, ws, chat, peer } = await setup(t, ({ path }, rows) => {
    if (!path.endsWith('/state')) return
    if (init) {
      init = false
      rows[0].hidden = true
      return
    }
    if (failOnce) {
      failOnce = false
      return { statusCode: 503 }
    }
  })
  const notices = []
  c.notifications.subscribe((v) => notices.push(v))
  const failed = wait(c, 'sync.failed', (v) => v.conversationId === chat.id && v.code === 'network')
  const saved = wait(c, 'messages.changed', (v) => v.conversationId === chat.id)
  const synced = wait(c, 'sync.completed')
  Object.assign(chat, { hidden: false, last_message_seq: 1 })
  const msg = incoming(
    ws,
    chat.id,
    1,
    { type: 'user', id: peer },
    { type: 'text', content: '未确认可见' },
  )
  await Promise.all([failed, saved, synced])
  assert.equal((await c.messages.get(msg.id)).id, msg.id)
  assert.deepEqual(notices, [])
})
test('新会话先查权限再提醒，找不到或无权访问不展示正文，HTTP 补拉不提醒', async (t) => {
  const { c, ws, rows, peer } = await setup(t)
  const notices = []
  c.notifications.subscribe((v) => notices.push(v))
  const newChat = state(peer, { last_message_seq: 1 })
  rows.push(newChat)
  const received = wait(c, 'notification.incoming', (n) => n.conversationId === newChat.id)
  const msg = incoming(ws, newChat.id, 1, newChat.entity, { type: 'text', content: '第一条' })
  const notice = await received
  assert.equal(notice.messageId, msg.id)
  assert.equal(notice.summary, '第一条')
  assert.equal(notice.sender, '未知用户')
  const done = wait(c, 'sync.completed')
  await done
  assert.equal(notices.length, 1)
  const invalid = state(peer)
  rows.push({ id: invalid.id, error: { code: 'conversation_unavailable' } })
  const removed = wait(c, 'conversations.changed', (v) => v.removed.includes(invalid.id))
  incoming(ws, invalid.id, 1, invalid.entity, { type: 'text', content: '不可读' })
  await removed
  await c.typing.get(newChat.id)
  assert.equal(notices.length, 1)
})

test(
  '设备上报失败不阻塞聊天；下一次 15 秒心跳重试，重复前台事件不并发上报',
  { timeout: 23000 },
  async (t) => {
    let calls = 0
    const { c, chat } = await setup(t, (req) => {
      if (req.path !== '/push/presence') return
      if (++calls === 1) return { statusCode: 503, code: 'network' }
      return { foreground: req.body.foreground }
    })
    const failed = wait(c, 'device.failed'),
      retried = wait(c, 'device.reported', (d) => d.foreground)
    await Promise.all([c.device.setForeground(true), c.device.setForeground(true)])
    await failed
    assert.equal(calls, 1)
    await c.drafts.save(chat.id, { content: '仍可操作' })
    assert.equal((await c.drafts.get(chat.id)).content, '仍可操作')
    await retried
    assert.equal(calls, 2)
  },
)
test('输入状态走现有 V2 连接，校验响应、会话与断线，不补发', async (t) => {
  const { c, ws, chat, group, app, requests } = await setup(t)
  const frames = []
  ws.on('message', (raw) => {
    const f = JSON.parse(raw)
    frames.push(f)
    ack(ws, f.id, f.payload.conversation_id === app.id ? 'forbidden' : null)
  })
  await assert.rejects(c.typing.start(group.id, '编辑中'), {
    code: 'unsupported_conversation_status',
  })
  for (const value of [undefined, '  ', '字'.repeat(33)])
    await assert.rejects(c.typing.start(chat.id, value), { code: 'invalid_status' })
  await c.typing.start(chat.id, '  正在录音  ')
  await c.typing.start(chat.id, '正在录音')
  assert.equal(frames.length, 1)
  const first = frames[0]
  assert.equal(first.kind, 'request')
  assert.equal(first.method, 'conversation.status')
  assert.equal(first.v, 2)
  assert.deepEqual(first.payload, { conversation_id: chat.id, status: '正在录音' })
  const updated = '𠮷'.repeat(32)
  await c.typing.start(chat.id, updated)
  assert.equal(frames.length, 2)
  assert.equal(frames[1].payload.status, updated)
  await c.typing.stop(chat.id)
  await assert.rejects(c.typing.start(app.id, '编辑中'), { code: 'forbidden' })
  await c.setOnline(false)
  await assert.rejects(c.typing.start(chat.id, '编辑中'), { code: 'realtime_unavailable' })
  assert.equal(requests.filter((r) => r.path.includes('/messages')).length, 0)
})

test('接收状态先给初值，只接受对方，收到其消息和断线后清除', async (t) => {
  const { c, ws, peer, userId, chat, group } = await setup(t)
  const sender = { type: 'user', id: peer },
    values = []
  const first = Promise.withResolvers(),
    stop = c.typing.watch(chat.id, (value) => {
      values.push(value?.status ?? null)
      first.resolve()
    })
  await first.promise
  status(ws, chat, { type: 'user', id: userId }, '本人')
  status(ws, group, sender, '群聊')
  status(ws, chat, sender, '长'.repeat(33))
  const changed = wait(c, 'typing.changed', (v) => v.status === '正在输入')
  status(ws, chat, sender, ' 正在输入 ')
  await changed
  assert.equal(await c.typing.get(group.id), null)
  assert.equal((await c.typing.get(chat.id)).sender.id, peer)
  const cleared = wait(c, 'typing.changed', (v) => v.status === null)
  const msg = {
    conversation_id: chat.id,
    seq: 1,
    id: uid(),
    sender,
    body: { type: 'text', content: '你好' },
  }
  push(ws, 'message', 'message.created', { message: msg }, { conversation_id: chat.id, seq: 1 })
  await cleared
  const second = wait(c, 'typing.changed', (v) => v.status === '处理中')
  status(ws, chat, sender, '处理中')
  await second
  await c.setOnline(false)
  assert.equal(await c.typing.get(chat.id), null)
  stop()
  assert.deepEqual(values, [null, '正在输入', null, '处理中', null])
})

test('输入续发和接收过期互相独立，切换对话不沿用旧发送状态', { timeout: 10000 }, async (t) => {
  const { c, ws, chat, app } = await setup(t)
  const second = Promise.withResolvers(),
    frames = []
  ws.on('message', (raw) => {
    const f = JSON.parse(raw)
    frames.push(f)
    ack(ws, f.id)
    if (frames.length === 2) second.resolve()
  })
  const expired = wait(c, 'typing.changed', (v) => v.status === null && v.conversationId === app.id)
  status(ws, app, app.entity, '处理中')
  await c.typing.start(chat.id, '平台状态')
  await second.promise
  await c.typing.start(app.id, '处理请求')
  await c.typing.stop(chat.id)
  await c.typing.stop(app.id)
  await expired
  assert.deepEqual(
    frames.map((f) => f.payload.status),
    ['平台状态', '平台状态', '处理请求'],
  )
  assert.equal(frames[2].payload.conversation_id, app.id)
  assert.notEqual(frames[0].id, frames[1].id)
  assert.equal(await c.typing.get(app.id), null)
})
