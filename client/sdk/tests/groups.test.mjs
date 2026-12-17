import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group } from './fixture.mjs'

test('单群校准失败时不重放写请求', async (t) => {
  const id = uid()
  let renamed = 0
  const { start, requests } = await fixture(t, ({ path }) => {
    if (path.endsWith('/name')) {
      renamed++
      return { conversation: { id } }
    }
    if (path.endsWith('/state')) return { statusCode: 503, code: 'network' }
  })
  const c = await start()
  assert.equal((await c.groups.rename(id, '测试')).syncPending, true)
  await assert.rejects(c.groups.setMemberRole(id, { id: uid(), type: 'user' }, 'owner'), {
    code: 'invalid_role',
  })
  assert.equal(renamed, 1)
  assert.equal(requests.filter((x) => x.path.endsWith('/name')).length, 1)
})
test('群命令复用资料，退群清除会话、关联消息、名单与检索，保留公开群', async (t) => {
  const id = uid(),
    owner = uid(),
    app = uid(),
    mid = uid(),
    user = uid(),
    empty = { owner: [], admin: [], member: [] }
  const groupRow = group({ id, last_message_seq: 1, entity: { type: 'group', id }, version: 1 })
  let joined = false,
    name = '原名',
    version = 1
  const { start, requests } = await fixture(t, ({ path, body, method }) => {
    if (path.endsWith('/contacts'))
      return { joined_group_ids: [], public_group_ids: [id], user_ids: [], app_ids: [], owned_app_ids: [] }
    if (path.endsWith('/resolve/groups'))
      return {
        groups: [
          {
            id,
            name,
            version,
            visibility: 'public',
            ...(joined ? { members: { user: { ...empty, owner: [owner] }, app: empty } } : {}),
          },
        ],
        removed: [],
        unchanged: [],
        deferred: [],
      }
    if (path.endsWith('/state')) return { conversations: joined ? [groupRow] : [] }
    if (path.endsWith('/sync/messages'))
      return {
        conversations: [
          {
            id,
            messages: [
              {
                id: mid,
                conversation_id: id,
                seq: 1,
                body: { type: 'text', content: '内部记录' },
                sender: { id: user, type: 'user' },
              },
            ],
            page: { has_more_before: false },
          },
        ],
      }
    if (path.endsWith('/join')) joined = true
    if (path.endsWith('/leave')) {
      joined = false
      return { conversation_id: id }
    }
    if (path.endsWith('/name')) name = body.name
    if (path.endsWith('/members')) {
      assert.deepEqual(body, { member_ids: [user], app_ids: [app] })
    }
    version++
    return { conversation: { id } }
  })
  const c = await start()
  await c.contacts.refresh()
  assert.equal((await c.groups.join(id)).syncPending, false)
  assert.equal((await c.contacts.getSummary()).joinedGroupCount, 1)
  await c.groups.rename(id, '新名')
  assert.equal((await c.contacts.getGroup(id)).name, '新名')
  await c.groups.addMembers(id, [
    { type: 'user', id: user },
    { type: 'user', id: user },
    { type: 'app', id: app },
  ])
  await c.groups.setMemberRole(id, { type: 'app', id: app }, 'admin')
  await c.groups.removeMember(id, { type: 'app', id: app })
  assert.ok(requests.some((r) => r.method === 'DELETE' && r.path.endsWith('/members/app/' + app)))
  assert.ok(requests.some((r) => r.method === 'PATCH' && r.path.endsWith('/members/app/' + app + '/role')))
  await c.messages.list({ conversationId: id, refresh: true })
  assert.equal((await c.messages.search({ keyword: '内部' })).items.length, 1)
  assert.equal((await c.groups.leave(id)).syncPending, false)
  assert.equal(requests.filter((r) => r.path.endsWith('/contacts')).length, 1)
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.getSummary()).joinedGroupCount, 0)
  assert.equal((await offline.contacts.getSummary()).publicGroupCount, 1)
  assert.equal(await offline.messages.get(mid), null)
  assert.equal((await offline.messages.search({ keyword: '内部' })).items.length, 0)
  assert.equal(await offline.conversations.get(id), null)
  await assert.rejects(offline.groups.join(id), { code: 'offline' })
})
test('仅群卡片变更后，仍可离线查看旧名单，联网按旧名单版本补齐变化', async (t) => {
  const id = uid(),
    a = uid(),
    b = uid(),
    g = group({ id, entity: { type: 'group', id }, version: 1 })
  const empty = { owner: [], admin: [], member: [] },
    versions = []
  let current = 1
  const { start } = await fixture(t, ({ path, params, body }) => {
    if (path.endsWith('/state')) return { conversations: [{ ...g, version: current }] }
    if (path.endsWith('/users'))
      return {
        users: body.items.map(({ id }) => ({ id, version: 1, name: '甲' })),
        removed: [],
        unchanged: [],
        deferred: [],
      }
    if (path.endsWith('/groups')) {
      const basic = params.get('include_members') === 'false',
        version = body.items[0].version
      if (!basic) versions.push(version)
      if (version === current) return { groups: [], unchanged: [id], removed: [], deferred: [] }
      return {
        groups: [
          {
            id,
            name: '群' + current,
            version: current,
            visibility: 'private',
            ...(basic
              ? { basic: true, member_count: 2 }
              : {
                  members: { user: { ...empty, owner: [a], member: current === 1 ? [] : [b] }, app: empty },
                  announcement: '公告' + current,
                }),
          },
        ],
        removed: [],
        unchanged: [],
        deferred: [],
      }
    }
  })
  const c = await start()
  await c.contacts.getGroup(id)
  const first = Promise.withResolvers(),
    updates = []
  const stop = c.contacts.watch(
    { kind: 'members', groupId: id },
    (v) => {
      updates.push(v.length)
      first.resolve()
    },
    first.reject,
  )
  await first.promise
  current = 2
  const row = (await c.conversations.list({ refresh: true }))[0]
  assert.equal(row.name, '群2')
  assert.equal(row.memberCount, 2)
  await c.setOnline(false)
  await c.presence.get('user', a)
  stop()
  assert.ok(!updates.includes(0))
  assert.equal((await c.contacts.listGroupMembers(id))[0].id, a)
  await c.close()
  const offline = await start(false)
  const restored = await offline.contacts.getGroup(id)
  assert.equal(restored.name, '群2')
  assert.equal(restored.announcement, '公告1')
  assert.equal(restored.members.user.owner[0], a)
  await offline.setOnline(true)
  const latest = await offline.contacts.getGroup(id)
  assert.deepEqual(latest.members.user.member, [b])
  assert.equal(latest.announcement, '公告2')
  assert.notEqual(versions.at(-1), 2)
})
