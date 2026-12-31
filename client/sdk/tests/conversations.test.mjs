import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group, message } from './fixture.mjs'

test('未打开群聊及离线重启都从末条系统事件生成摘要，不请求历史消息', async (t) => {
  const id = uid()
  const row = group({
    id,
    last_message: {
      id: uid(),
      conversation_id: id,
      seq: 10,
      sender: { type: 'system' },
      body: {
        type: 'system_event',
        event: 'group_members_invited',
        inviter: { display_name: '张三' },
        invitees: [{ display_name: '李四' }],
      },
    },
  })
  const { start, requests } = await fixture(t, () => ({ conversations: [row] }))
  const online = await start()
  const [card] = await online.conversations.list()
  assert.equal(card.lastMessage.summary, '张三 邀请 李四 加入群聊')
  assert.equal(card.lastMessage.body, undefined)
  await online.close()
  const offline = await start(false)
  assert.equal((await offline.conversations.get(id)).lastMessage.summary, card.lastMessage.summary)
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/v2/sync/state'],
  )
})

test('UI conversation previews preserve literal mention tokens online and after offline restart', async (t) => {
  for (const token of ['{(@user/all)}', `{(@user/${uid()})}`, `{{@app/${uid()}}}`]) {
    const chat = group(),
      summary = `Literal ${token}`
    chat.last_message = {
      ...message(chat.id, chat.last_message_seq),
      summary,
      body: { type: 'ui', version: 1, blocks: [{ type: 'text', text: summary }] },
    }
    const f = await fixture(t, ({ path }) => {
      if (path === '/v2/sync/state') return { conversations: [chat] }
    })
    const c = await f.start()
    const card = await c.conversations.get(chat.id, { refresh: true })
    assert.equal(card.lastMessage.summary, summary)
    assert.equal(card.lastMessage.mentionIds, undefined)
    assert.equal(card.summary, summary)
    const mentionId = token.match(/[0-9a-f-]{36}/)?.[0]
    // Sender profiles may resolve normally; literal text must not enroll its IDs.
    assert.equal(
      f.requests.some((r) =>
        r.path.startsWith('/v2/resolve/') && r.body.items.some((item) => item.id === mentionId),
      ),
      false,
    )
    await c.close()
    const before = f.requests.length
    const offline = await f.start(false)
    assert.equal((await offline.conversations.get(chat.id)).lastMessage.summary, summary)
    assert.equal(f.requests.length, before)
  }
})

test('末条摘要只用本账号现有资料展开多个提及，补齐和改名时重读，离线仍可展示', async (t) => {
  const user = uid(),
    app = uid(),
    sender = uid(),
    other = uid()
  const chat = group()
  const content = [
    '**请**',
    '{(@user/' + user.toUpperCase() + ')}',
    '{(@app/' + app + ')}',
    '{(@user/all)}',
    '{(@user/' + user + ')}',
    '{(@app/' + other + ')}',
    '确认时间',
  ].join(' ')
  chat.last_message = {
    id: uid(),
    seq: 10,
    conversation_id: chat.id,
    sender: { type: 'user', id: sender },
    body: { type: 'markdown', content },
  }
  let version = 1
  const { start, requests } = await fixture(t, ({ path, body }) => {
    if (path === '/v2/sync/state') return { conversations: [chat] }
    if (path === '/v2/resolve/users')
      return {
        users: body.items.map(({ id }) => ({
          id,
          version,
          name: '姓名',
          nickname: id === sender ? '发送人' : version === 1 ? '小林' : '新昵称',
        })),
        unchanged: [],
        removed: [],
        deferred: [],
      }
    if (path === '/v2/resolve/apps')
      return {
        apps: [{ id: app, version: 1, name: '助手', creator_user_id: null }],
        unchanged: [],
        removed: [],
        deferred: [],
      }
  })
  const c = await start()
  await c.contacts.getUser(sender)
  await c.contacts.getApp(app)
  const before = requests.length
  const initial = Promise.withResolvers(),
    known = Promise.withResolvers(),
    renamed = Promise.withResolvers()
  const stop = c.conversations.watch(
    {},
    ([row]) => {
      initial.resolve(row)
      if (row.lastMessage.summary.includes('@小林')) known.resolve(row)
      if (row.lastMessage.summary.includes('@新昵称')) renamed.resolve(row)
    },
    initial.reject,
  )
  const row = await initial.promise
  assert.equal(row.lastMessage.summary, '请 @用户 @助手 @所有人 @用户 @应用 确认时间')
  assert.deepEqual(
    requests.slice(before).map((x) => x.path),
    ['/v2/sync/state'],
  )
  assert.equal(row.lastMessage.body, undefined)
  await c.contacts.getUser(user)
  assert.equal(
    (await known.promise).lastMessage.summary,
    '请 @小林 @助手 @所有人 @小林 @应用 确认时间',
  )
  version++
  await c.contacts.getUser(user, { refresh: true })
  const updated = await renamed.promise
  assert.equal(updated.lastMessage.summary, '请 @新昵称 @助手 @所有人 @新昵称 @应用 确认时间')
  stop()
  await c.close()
  const count = requests.length
  const offline = await start(false)
  assert.equal(
    (await offline.conversations.get(chat.id)).lastMessage.summary,
    updated.lastMessage.summary,
  )
  assert.equal(requests.length, count)
})

test('订阅读取失败时业务错误回调抛出或拒绝，下一次事件仍可重新读取', async () => {
  const { createClient } = await import('../dist/typescript/index.js')
  let emit,
    reads = 0,
    received = 0,
    errors = 0
  const client = await createClient({
    serverId: 'local',
    serverUrl: 'http://127.0.0.1',
    userId: uid(),
    host: async (_, receive) => {
      emit = () =>
        receive({ t: 'event', name: 'conversations.changed', data: { ids: [], removed: [] } })
      return {
        post: ({ op, id }) =>
          receive(
            op === 'conversations.list' && ++reads <= 2
              ? { t: 'reply', id, error: 'network' }
              : { t: 'reply', id, value: [] },
          ),
        close() {},
      }
    },
  })
  await client.start()
  const off = client.conversations.watch(
    {},
    () => {
      received++
    },
    () => {
      if (++errors === 1) throw Error('同步回调异常')
      return Promise.reject(Error('异步回调异常'))
    },
  )
  const tick = () => new Promise((r) => setImmediate(r))
  await tick()
  emit()
  await tick()
  emit()
  await tick()
  off()
  await client.close()
  assert.deepEqual({ reads, errors, received }, { reads: 3, errors: 2, received: 1 })
})

test('会话订阅跳过无关资料，只处理当前页的实体、末条发送人和会话变化', async () => {
  const { createClient } = await import('../dist/typescript/index.js')
  const peer = uid(),
    sender = uid(),
    cid = uid(),
    calls = []
  let emit
  const c = await createClient({
    serverId: 'list',
    serverUrl: 'https://example.test',
    userId: uid(),
    host: async (_, receive) => {
      emit = (name, data) => receive({ t: 'event', name, data })
      return {
        post: ({ op, id, args }) => {
          if (op === 'conversations.list') calls.push(args)
          receive({
            t: 'reply',
            id,
            value:
              op === 'conversations.list'
                ? [
                    {
                      id: cid,
                      type: 'direct',
                      entityProfile: { id: peer, type: 'user' },
                      lastMessage: { senderId: sender },
                    },
                  ]
                : {},
          })
        },
        close() {},
      }
    },
  })
  await c.start()
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  const off = c.conversations.watch({}, () => {})
  await tick()
  emit('profiles.changed', { kind: 'users', ids: [uid()], removed: [] })
  emit('profiles.invalidated', { type: 'user', id: uid() })
  await tick()
  assert.equal(calls.length, 1)
  emit('profiles.invalidated', { type: 'user', id: peer })
  await tick()
  assert.deepEqual(calls[1].targets, [{ type: 'user', id: peer }])
  emit('profiles.changed', { kind: 'users', ids: [], removed: [sender] })
  await tick()
  assert.equal(calls.length, 3)
  emit('conversations.changed', { ids: [uid()], removed: [] })
  await tick()
  assert.equal(calls.length, 4)
  off()
  await c.close()
})
test('会话原始名称、头像和末条发送人不被关联资料覆盖，离线仍能自行选择姓名或昵称', async (t) => {
  const peer = uid(),
    mid = uid()
  const source = {
    id: peer,
    type: 'user',
    name: '联系人原名',
    nickname: '联系人昵称',
    avatar: '/contact.webp',
  }
  const chat = group({
    type: 'direct',
    version: 1,
    entity: { type: 'user', id: peer },
    name: '会话原名',
    avatar: '/conversation.webp',
  })
  chat.last_message = {
    id: mid,
    seq: 10,
    conversation_id: chat.id,
    body: { type: 'text', content: '内容' },
    sender: { type: 'user', id: peer, name: '消息原名', nickname: '消息昵称' },
  }
  const { start, requests } = await fixture(t, ({ path }) => {
    if (path.endsWith('/state')) return { conversations: [chat] }
    if (path === '/v2/resolve/users')
      return {
        users: [{ ...source, version: 1, email: 'private@example.test', phone: '123' }],
        removed: [],
        unchanged: [],
        deferred: [],
      }
    if (path.endsWith('/reactions/users'))
      return {
        conversation_id: chat.id,
        message_id: mid,
        text: '赞',
        users: [{ id: peer, type: 'user' }],
      }
  })
  const c = await start()
  const check = (card) => {
    assert.equal(card.name, '会话原名')
    assert.equal(card.avatar, '/conversation.webp')
    assert.deepEqual(card.entityProfile, source)
    assert.equal(card.lastMessage.senderName, '消息原名')
    assert.deepEqual(card.lastMessage.senderProfile, source)
  }
  check((await c.conversations.list())[0])
  const [reaction] = await c.messages.listReactionUsers(chat.id, mid, '赞')
  assert.equal(reaction.name, source.name)
  assert.deepEqual(reaction.profile, source)
  await c.close()
  const count = requests.length
  const second = await start(false)
  check(await second.conversations.get(chat.id))
  assert.equal(requests.length, count)
})
test('冷启动批量装配末条和轻量群资料，话题跟随父会话、免打扰单独汇总，订阅收到已读', async (t) => {
  const member = uid(),
    id = uid(),
    sender = uid(),
    mid = uid(),
    now = new Date().toISOString(),
    created_at = '2020-01-01T00:00:00Z'
  const parent = group({
    id,
    entity: { type: 'group', id },
    version: 1,
    created_at,
    last_read_seq: 8,
    last_mentioned_seq: 10,
    can_send: true,
    can_moderate_messages: true,
    last_message: {
      id: mid,
      seq: 10,
      conversation_id: id,
      body: { type: 'text', content: '摘要' },
      sender: { type: 'user', id: sender },
      created_at: now,
    },
  })
  const assistant = group({ is_builtin_assistant: true, last_read_seq: 10, created_at }),
    pin = group({ pinned: true, muted: true, created_at })
  const topic = group({
    type: 'topic',
    participating: true,
    archived: false,
    parent_conversation_id: id,
    source_message_id: mid,
    source_message_seq: 10,
    last_read_seq: 10,
    created_at: now,
  })
  const inactive = { ...topic, id: uid(), created_at }
  const archived = {
    ...inactive,
    id: uid(),
    archived: true,
    last_read_seq: 0,
    created_at: '2019-01-01T00:00:00Z',
  }
  const unjoined = {
    ...inactive,
    id: uid(),
    participating: false,
    last_read_seq: 0,
    created_at: '2018-01-01T00:00:00Z',
  }
  const items = [parent, assistant, pin, topic, inactive, archived, unjoined]
  const { start, requests } = await fixture(t, ({ path, params, body }) => {
    if (path.endsWith('/state')) return { conversations: items }
    if (path.endsWith('/groups'))
      return {
        groups: [
          {
            id,
            name: '研发群',
            version: 1,
            ...(params.get('include_members') === 'false'
              ? { basic: true, member_count: 1 }
              : {
                  members: {
                    user: { owner: [member], admin: [], member: [] },
                    app: { owner: [], admin: [], member: [] },
                  },
                }),
          },
        ],
        removed: [],
        unchanged: [],
        deferred: [],
      }
    if (path.endsWith('/users'))
      return {
        users: [{ id: sender, version: 1, name: '甲' }],
        removed: [],
        unchanged: [],
        deferred: [],
      }
  })
  const c = await start()
  const list = await c.conversations.list()
  assert.deepEqual(
    list.map((v) => v.id),
    [assistant.id, pin.id, id, topic.id, inactive.id, archived.id, unjoined.id],
  )
  assert.equal(list[2].name, '研发群')
  assert.equal(list[2].lastMessage.senderName, '甲')
  assert.equal(list[2].lastMessage.summary, '摘要')
  assert.equal(list[2].memberCount, 1)
  assert.equal(list[2].canSend, true)
  assert.equal(list[5].archived, true)
  assert.equal(list[6].participating, false)
  assert.equal(list[6].unreadCount, 0)
  assert.deepEqual(
    (await c.conversations.list({ parentId: id })).map((row) => row.id),
    [topic.id, inactive.id, archived.id, unjoined.id],
  )
  assert.equal(
    requests.find((x) => x.path.endsWith('/state')).params.get('include_last_message'),
    'true',
  )
  assert.equal(requests.filter((x) => x.path.endsWith('/groups')).length, 1)
  assert.equal((await c.contacts.getGroup(id)).members.user.owner[0], member)
  assert.equal(requests.filter((x) => x.path.endsWith('/groups')).length, 2)
  assert.ok(!requests.some((x) => x.path.endsWith('/messages') || x.path.endsWith('/contacts')))
  assert.deepEqual(await c.conversations.getUnreadSummary(), {
    total: 11,
    unmuted: 2,
    conversations: 2,
    mentioned: 1,
  })
  await c.setOnline(false)
  const ready = Promise.withResolvers(),
    done = Promise.withResolvers()
  const off = c.conversations.watchUnreadSummary((x) =>
    x.unmuted === 0 ? done.resolve() : ready.resolve(),
  )
  await ready.promise
  await c.conversations.markRead(id, 10)
  await done.promise
  off()
  await c.close()
  const local = await start(false)
  assert.equal((await local.conversations.get(id)).lastMessage.summary, '摘要')
  const initial = Promise.withResolvers()
  const stop = local.conversations.watch({}, initial.resolve, initial.reject)
  assert.deepEqual(
    (await initial.promise).map((row) => row.id),
    list.map((row) => row.id),
  )
  stop()
})
