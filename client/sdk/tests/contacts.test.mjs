import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture, uid } from './fixture.mjs'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const directory = () => ({
  user_ids: [],
  app_ids: [],
  owned_app_ids: [],
  joined_group_ids: [],
  public_group_ids: [],
})
const push = (ws, event, payload) =>
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: event === 'system.ready' ? 'system' : 'personal_state',
      event,
      payload,
    }),
  )
function waitFor(c, name, ok = () => true) {
  const d = Promise.withResolvers()
  const stop = c.subscribe((e) => {
    if (e.name === name && ok(e.data)) {
      stop()
      d.resolve(e.data)
    }
  })
  return d.promise
}

test('只有主动刷新获取目录；并发合并，重连和通知不拉取，失败保留已提交目录', async (t) => {
  const g = uid(),
    a = uid(),
    d = directory()
  d.joined_group_ids = [g]
  d.public_group_ids = [g, uid()]
  d.app_ids = [a]
  d.owned_app_ids = [a]
  d.user_ids = Array.from({ length: 501 }, uid)
  const accepted = Promise.withResolvers(),
    release = Promise.withResolvers()
  let response = d,
    hits = 0
  const { start, wss, requests } = await fixture(t, async ({ path }) => {
    if (path === '/v2/sync/contacts') {
      hits++
      if (hits === 1) {
        accepted.resolve()
        await release.promise
      }
      return response
    }
  })
  const socket = once(wss, 'connection')
  let c = await start()
  const [ws] = await socket
  const firstReady = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(ws, 'system.ready', {})
  await firstReady
  await assert.rejects(c.contacts.listUsers(), { code: 'directory_not_ready' })
  assert.equal(hits, 0)
  const calls = [c.contacts.refresh()]
  await accepted.promise
  calls.push(...Array.from({ length: 10 }, () => c.contacts.refresh()))
  await c.presence.get('user', uid())
  release.resolve()
  const results = await Promise.all(calls)
  const summary = {
    userCount: 501,
    groupCount: 2,
    joinedGroupCount: 1,
    publicGroupCount: 2,
    appCount: 1,
    ownedAppCount: 1,
  }
  results.forEach((r) => assert.deepEqual(r, summary))
  assert.equal(hits, 1)
  await c.setOnline(false)
  const reconnect = once(wss, 'connection')
  await c.setOnline(true)
  const [second] = await reconnect
  const ready = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(second, 'system.ready', {})
  await ready
  push(second, 'contact.directory.updated', { scope: 'users', revision: 2 })
  await c.sync()
  assert.deepEqual(await c.contacts.getSummary(), summary)
  assert.equal(hits, 1)
  assert.equal(requests.filter((r) => r.path.includes('/resolve/')).length, 0)
  response = { ...directory(), app_ids: null }
  await assert.rejects(c.contacts.refresh())
  assert.equal(hits, 2)
  await c.close()
  c = await start(false)
  assert.deepEqual(await c.contacts.getSummary(), summary)
  await c.setOnline(true)
  response = directory()
  assert.equal((await c.contacts.refresh()).userCount, 0)
  await c.close()
  c = await start(false)
  assert.deepEqual(await c.contacts.listUsers(), [])
})

function resolved(kind, items, rows) {
  const data = { [kind]: [], unchanged: [], removed: [], deferred: [] }
  for (const item of items) {
    const row = rows.get(item.id)
    if (!row) data.removed.push(item.id)
    else if (row.version === item.version) data.unchanged.push(item.id)
    else data[kind].push(row)
  }
  return data
}
const roster = (owner, members = []) => ({
  user: { owner: [owner], admin: [], member: members },
  app: { owner: [], admin: [], member: [] },
})

test('本地优先订阅在联网恢复后先返回缓存，显式刷新一次才校准并更新列表', async (t) => {
  const id = uid()
  const records = new Map([[id, { id, name: '旧名', version: 1 }]])
  const { start, requests } = await fixture(t, ({ path, body }) => {
    if (path === '/v2/sync/contacts') return { ...directory(), user_ids: [id] }
    if (path === '/v2/resolve/users') return resolved('users', body.items, records)
  })
  const first = await start()
  await first.contacts.refresh()
  await first.contacts.listUsers()
  await first.close()

  records.set(id, { id, name: '新名', version: 2 })
  const book = (await start()).contacts
  const counts = () => requests.filter(({ path }) => path === '/v2/sync/contacts' || path === '/v2/resolve/users').length
  const before = counts()
  const local = Promise.withResolvers()
  const updated = Promise.withResolvers()
  const stop = book.watch(
    { kind: 'all', initial: 'local' },
    (rows) => {
      local.resolve(rows)
      if (rows[0]?.name === '新名') updated.resolve()
    },
    (error) => { local.reject(error); updated.reject(error) },
  )
  assert.equal((await local.promise)[0].name, '旧名')
  assert.equal(counts(), before)
  await book.refresh()
  await updated.promise
  stop()
  assert.equal(counts(), before + 2)
})

test('按目录而不是资料缓存列出联系人，群和应用分类、授权降级、搜索和离线恢复', async (t) => {
  const me = uid(),
    user = uid(),
    third = uid(),
    g = uid(),
    sys = uid(),
    owned = uid(),
    shared = uid()
  const d = directory()
  d.user_ids = [me, user]
  d.joined_group_ids = [g]
  d.public_group_ids = [g]
  d.app_ids = [sys, owned, shared]
  d.owned_app_ids = [owned]
  const profiles = new Map([
    [me, { id: me, name: '甲', online: true, version: 2 }],
    [user, { id: user, name: '乙', nickname: '中文', version: 0, online: false, email: 'B@org.test' }],
    [third, { id: third, name: '目录外', version: 0 }],
    [
      g,
      {
        id: g,
        name: '研发部',
        visibility: 'public',
        version: 1,
        members: roster(me, [user, third]),
        announcement: '内部公告',
      },
    ],
    [sys, { id: sys, name: '系统', creator_user_id: null, version: 0 }],
    [owned, { id: owned, name: '工具', creator_user_id: me, version: 0 }],
    [shared, { id: shared, name: '共享', creator_user_id: user, version: 0 }],
  ])
  const { start, wss } = await fixture(t, ({ path, body }) => {
    if (path === '/v2/sync/contacts') return d
    if (path.startsWith('/v2/resolve/')) return resolved(path.split('/').pop(), body.items, profiles)
  })
  const socket = once(wss, 'connection')
  let c = await start()
  const [ws] = await socket
  const a = c.contacts
  await a.refresh()
  const initial = Promise.withResolvers(),
    changed = Promise.withResolvers()
  const stop = a.watch(
    { kind: 'users' },
    (page) => {
      initial.resolve(page)
      if (page.some((row) => row.nickname === '已修改')) changed.resolve(page)
    },
    initial.reject,
  )
  assert.equal((await initial.promise).length, 2)
  assert.equal((await a.getUser(third)).inDirectory, false)
  assert.equal((await c.presence.get('user', me)).online, true)
  assert.equal((await a.listUsers({ keyword: 'b@org' }))[0].id, user)
  assert.equal((await a.listUsers()).length, 2)
  assert.equal((await a.listGroups({ visibility: 'public', joined: true }))[0].memberCount, 3)
  assert.equal((await a.listGroups())[0].members, undefined)
  assert.equal((await a.listGroupMembers(g, { role: 'owner' }))[0].id, me)
  assert.equal((await a.listGroupMembers(g, { role: 'member', keyword: '中文' }))[0].id, user)
  assert.equal((await a.search({ keyword: '目录外' })).length, 0)
  for (const [owner, id] of [
    ['me', owned],
    ['system', sys],
    ['others', shared],
  ])
    assert.deepEqual(
      (await a.listApps({ owner })).map((x) => x.id),
      [id],
    )
  profiles.set(user, { ...profiles.get(user), nickname: '已修改', version: 3 })
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'entity',
      event: 'user.profile.updated',
      payload: { type: 'user', id: user, version: 3 },
    }),
  )
  await changed.promise
  stop()
  await c.close()
  c = await start(false)
  assert.equal((await c.contacts.listGroupMembers(g)).length, 3)
  assert.equal((await c.contacts.search({ keyword: '已修改' })).length, 1)
  assert.equal((await c.presence.get('user', me)).online, null)
  d.user_ids = [me]
  d.joined_group_ids = []
  d.app_ids = [sys, owned]
  profiles.delete(shared)
  profiles.set(g, { id: g, name: '研发部', visibility: 'public', version: 2 })
  await c.setOnline(true)
  await c.contacts.refresh()
  await c.close()
  c = await start(false)
  assert.equal((await c.contacts.listGroups({ joined: true })).length, 0)
  assert.equal((await c.contacts.listApps()).length, 2)
  assert.equal((await c.contacts.listUsers()).length, 1)
  assert.equal((await c.contacts.getUser(user)).nickname, '已修改')
  await assert.rejects(c.contacts.getApp(shared), { code: 'offline' })
  await assert.rejects(c.contacts.listGroupMembers(g), (e) => ['not_joined', 'offline'].includes(e.code))
})

test('在线状态和无关实体变化不触发资料订阅重查，断线回到未知状态', async (t) => {
  const id = uid(),
    other = uid(),
    data = directory()
  data.user_ids = [id, other]
  const rows = new Map([
    [id, { id, name: '甲', version: 1, online: false }],
    [other, { id: other, name: '乙', version: 1 }],
  ])
  const { start, wss, requests } = await fixture(t, ({ path, body }) =>
    path.endsWith('/contacts')
      ? data
      : path.endsWith('/users')
        ? resolved('users', body.items, rows)
        : undefined,
  )
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  await c.contacts.refresh()
  await c.contacts.listUsers()
  const watched = Promise.withResolvers(),
    initial = Promise.withResolvers(),
    online = Promise.withResolvers(),
    reset = Promise.withResolvers()
  let calls = 0
  const off = c.contacts.watchUser(id, (v) => {
    calls++
    watched.resolve(v)
  })
  const stop = c.presence.watch('user', id, (v) => {
    if (v.online === false) initial.resolve()
    else if (v.online === true) online.resolve()
    else reset.resolve()
  })
  assert.equal((await watched.promise).online, undefined)
  await initial.promise
  const before = requests.length
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'ephemeral',
      event: 'user.presence.updated',
      payload: { user_id: id, online: true },
    }),
  )
  await online.promise
  const seen = waitFor(c, 'profiles.invalidated', (e) => e.id === other)
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'entity',
      event: 'user.profile.updated',
      payload: { type: 'user', id: other, version: 2 },
    }),
  )
  await seen
  await c.contacts.getSummary()
  assert.equal(calls, 1)
  assert.equal(requests.length, before)
  await c.setOnline(false)
  await reset.promise
  assert.equal(calls, 1)
  off()
  stop()
})

test('批量查询等待其他群期间撤销缓存命中项，最终结果不携带旧名单', async (t) => {
  const a = uid(),
    b = uid(),
    u = uid(),
    slow = Promise.withResolvers(),
    release = Promise.withResolvers()
  const values = new Map(
    [a, b].map((id) => [
      id,
      { id, version: 1, name: '群', members: roster(u), announcement: '仅成员可见' },
    ]),
  )
  const { start, wss } = await fixture(t, async ({ path, body }) => {
    if (!path.endsWith('/groups')) return
    const reply = resolved('groups', body.items, values)
    if (body.items.some((i) => i.id === b)) {
      slow.resolve()
      await release.promise
    }
    return reply
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  assert.equal((await c.contacts.getGroup(a)).announcement, '仅成员可见')
  const query = c.contacts.getGroups([a, b, a])
  await slow.promise
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === a)
  push(ws, 'conversation.removed', { conversation_id: a, access_revoked: true })
  await invalid
  release.resolve()
  const result = await query
  assert.deepEqual(
    result.map((g) => g?.id ?? null),
    [null, b, null],
  )
})

test('批量应用查询隔离在途失权、缺失项和重复项，不吞网络错误', async (t) => {
  const a = uid(),
    b = uid(),
    other = uid(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const values = new Map([a, b].map((id) => [id, { id, version: 1, name: '应用' }]))
  let broken = false
  const { start, wss } = await fixture(t, async ({ path, body }) => {
    if (!path.endsWith('/apps')) return
    if (broken) return { statusCode: 503, code: 'network' }
    const reply = resolved('apps', body.items, values)
    started.resolve()
    await release.promise
    return reply
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  const query = c.contacts.getApps([b, a, other, b])
  await started.promise
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === a)
  push(ws, 'contact.directory.updated', { scope: 'apps', app_id: a })
  await invalid
  release.resolve()
  assert.deepEqual(
    (await query).map((r) => r?.id ?? null),
    [b, null, null, b],
  )
  broken = true
  await assert.rejects(c.contacts.getApps([b, uid()]), { code: 'network' })
})

test('在途目录不得复活已退出公开群或已确认失权的应用，后续刷新仍能重新授权', async (t) => {
  const g = uid(),
    app = uid(),
    d = directory(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  d.joined_group_ids = [g]
  d.public_group_ids = [g]
  d.app_ids = [app]
  d.owned_app_ids = [app]
  let count = 0
  const { start, wss } = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/contacts')) {
      const reply = structuredClone(d)
      if (++count === 2) {
        started.resolve()
        await release.promise
      }
      return reply
    }
    if (path.endsWith('/apps')) return resolved('apps', body.items, new Map())
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  await c.contacts.refresh()
  d.user_ids = [uid()]
  const old = c.contacts.refresh()
  await started.promise
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === g)
  push(ws, 'conversation.removed', { conversation_id: g, access_revoked: true })
  await invalid
  assert.equal(await c.contacts.getApp(app), null)
  release.resolve()
  const result = await old
  assert.equal(result.joinedGroupCount, 0)
  assert.equal(result.publicGroupCount, 1)
  assert.equal(result.appCount, 0)
  assert.equal(result.ownedAppCount, 0)
  assert.equal(result.userCount, 1)
  await c.close()
  const offline = await start(false)
  assert.deepEqual(await offline.contacts.getSummary(), result)
  await offline.setOnline(true)
  const fresh = await offline.contacts.refresh()
  assert.equal(fresh.joinedGroupCount, 1)
  assert.equal(fresh.appCount, 1)
  assert.equal(count, 3)
})

test('断线之前的 HTTP 响应不能确认重连后的资料校准', async (t) => {
  const id = uid(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const records = new Map([[id, { id, name: '旧资料', version: 1 }]])
  let calls = 0
  const { start, wss } = await fixture(t, async ({ path, body }) => {
    if (!path.endsWith('/users')) return
    const reply = resolved('users', body.items, records)
    if (++calls === 2) {
      started.resolve()
      await release.promise
    }
    return reply
  })
  const connected = once(wss, 'connection'),
    c = await start(),
    [ws] = await connected
  const init = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(ws, 'system.ready', {})
  await init
  await c.contacts.getUser(id)
  const old = c.contacts.getUser(id, { refresh: true })
  await started.promise
  await c.setOnline(false)
  records.set(id, { id, name: '新资料', version: 2 })
  const next = once(wss, 'connection')
  await c.setOnline(true)
  const [again] = await next
  const ready = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(again, 'system.ready', {})
  await ready
  const current = c.contacts.getUser(id)
  await c.presence.get('user', id)
  release.resolve()
  const results = await Promise.all([old, current])
  assert.deepEqual(
    results.map((r) => r.name),
    ['新资料', '新资料'],
  )
  assert.equal(calls, 3)
})

test('重连后列表收到单个用户事件只校准该用户，手动刷新再补查其余用户', async (t) => {
  const d = directory(),
    target = uid(),
    other = uid()
  d.user_ids = [target, other]
  const records = new Map(d.user_ids.map((id) => [id, { id, name: '旧名', version: 1 }]))
  const { start, wss, requests } = await fixture(t, ({ path, body }) =>
    path.endsWith('/contacts')
      ? d
      : path.endsWith('/users')
        ? resolved('users', body.items, records)
        : undefined,
  )
  const connected = once(wss, 'connection'),
    c = await start(),
    [ws] = await connected
  const init = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(ws, 'system.ready', {})
  await init
  await c.contacts.refresh()
  await c.contacts.listUsers()
  const initial = Promise.withResolvers(),
    changed = Promise.withResolvers(),
    complete = Promise.withResolvers()
  const stop = c.contacts.watch(
    { kind: 'users' },
    (items) => {
      initial.resolve()
      if (items.some((v) => v.name === '新名')) changed.resolve()
      if (items.every((v) => v.name === '新名')) complete.resolve()
    },
    changed.reject,
  )
  await initial.promise
  const from = requests.length
  await c.setOnline(false)
  for (const id of d.user_ids) records.set(id, { id, name: '新名', version: 2 })
  const next = once(wss, 'connection')
  await c.setOnline(true)
  const [again] = await next
  const ready = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(again, 'system.ready', {})
  await ready
  again.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: 'entity',
      event: 'user.profile.updated',
      payload: { type: 'user', id: target, version: 2 },
    }),
  )
  await changed.promise
  const fetched = () =>
    requests
      .slice(from)
      .filter((r) => r.path.endsWith('/users'))
      .flatMap((r) => r.body.items.map((i) => i.id))
  assert.deepEqual(fetched(), [target])
  assert.equal(requests.filter((r) => r.path.endsWith('/contacts')).length, 1)
  await c.contacts.refresh()
  await complete.promise
  stop()
  assert.deepEqual(fetched(), [target, other])
})

test('重连只校准单项订阅，主动刷新相同目录后再校准列表', async (t) => {
  const single = uid(),
    other = uid(),
    d = directory()
  d.user_ids = [single, other]
  const records = new Map([single, other].map((id) => [id, { id, name: '旧名', version: 1 }]))
  const { start, wss, requests } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/contacts')) return d
    if (path.endsWith('/users')) return resolved('users', body.items, records)
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  const ready = waitFor(c, 'connection.changed', (v) => v === 'ready')
  push(ws, 'system.ready', {})
  await ready
  await c.contacts.refresh()
  await c.contacts.listUsers()
  const one = Promise.withResolvers(),
    list = Promise.withResolvers(),
    first = Promise.withResolvers(),
    second = Promise.withResolvers()
  const stopOne = c.contacts.watchUser(
    single,
    (u) => {
      if (u.name === '新名') one.resolve()
      else first.resolve()
    },
    one.reject,
  )
  const stopList = c.contacts.watch(
    { kind: 'users' },
    (users) => {
      if (users.some((u) => u.id === other && u.name === '新名')) list.resolve()
      else second.resolve()
    },
    list.reject,
  )
  await Promise.all([first.promise, second.promise])
  await c.setOnline(false)
  for (const id of [single, other]) records.set(id, { id, name: '新名', version: 2 })
  const from = requests.length
  const next = once(wss, 'connection')
  await c.setOnline(true)
  const [reconnected] = await next
  push(reconnected, 'system.ready', {})
  await one.promise
  // 单项校准带来的本地列表重绘不得把整份目录也拉一遍。
  await c.contacts.getSummary()
  assert.deepEqual(
    requests
      .slice(from)
      .filter((r) => r.path.endsWith('/users'))
      .flatMap((r) => r.body.items.map((x) => x.id)),
    [single],
  )
  assert.equal(requests.filter((r) => r.path.endsWith('/contacts')).length, 1)
  await c.contacts.refresh()
  await list.promise
  assert.equal(requests.filter((r) => r.path.endsWith('/contacts')).length, 2)
  stopOne()
  stopList()
})

test('失效、目录移除和按 ID 确认失权均将对应 Presence 通知为未知', async (t) => {
  const ids = [uid(), uid(), uid(), uid()],
    d = directory()
  d.app_ids = [...ids]
  const rows = new Map(ids.map((id) => [id, { id, name: '应用', version: 1, online: true }]))
  const { start, wss } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/contacts')) return d
    if (path.endsWith('/apps')) return resolved('apps', body.items, rows)
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  await c.contacts.refresh()
  await c.contacts.getApps(ids)
  const values = ids.map(() => [])
  const stops = ids.map((id, i) => c.presence.watch('app', id, (v) => values[i].push(v.online)))
  await c.contacts.getSummary()
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === ids[0])
  push(ws, 'contact.directory.updated', { scope: 'apps', app_id: ids[0] })
  await invalid
  d.app_ids.splice(1, 1)
  await c.contacts.refresh()
  rows.delete(ids[2])
  assert.equal(await c.contacts.getApp(ids[2], { refresh: true }), null)
  await c.contacts.getSummary()
  stops.forEach((stop) => stop())
  assert.deepEqual(values, [[true, null], [true, null], [true, null], [true]])
})

test('校准确认完整群降为公开资料时，在途快照不能把已加入关系写回', async (t) => {
  const g = uid(),
    d = directory(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  d.joined_group_ids = [g]
  d.public_group_ids = [g]
  const rows = new Map([[g, { id: g, version: 1, visibility: 'public', members: roster(uid()) }]])
  let first = true
  const { start } = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/contacts')) {
      if (!first) {
        started.resolve()
        await release.promise
      }
      first = false
      return d
    }
    if (path.endsWith('/groups')) return resolved('groups', body.items, rows)
  })
  const c = await start()
  await c.contacts.refresh()
  assert.ok((await c.contacts.getGroup(g)).joined)
  const refresh = c.contacts.refresh()
  await started.promise
  rows.set(g, { id: g, version: 2, visibility: 'public' })
  assert.equal((await c.contacts.getGroup(g, { refresh: true })).joined, false)
  release.resolve()
  assert.equal((await refresh).joinedGroupCount, 0)
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.listGroups())[0].joined, false)
})

test('旧资料版本属于校准失败，不能伪装成无权访问的 null', async (t) => {
  const id = uid()
  let version = 4
  const { start } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/users'))
      return resolved('users', body.items, new Map([[id, { id, version, name: '成员' }]]))
  })
  const c = await start()
  await c.contacts.getUsers([id])
  version = 3
  await assert.rejects(c.contacts.getUsers([id], { refresh: true }), { code: 'stale_profile' })
  assert.equal((await c.contacts.getUser(id)).version, 4)
})

function groupFixture(t) {
  const g = uid(),
    member = uid(),
    d = directory(),
    rows = new Map([
      [
        g,
        {
          id: g,
          name: '公开群',
          visibility: 'public',
          version: 1,
          members: roster(member),
          announcement: '内部公告',
        },
      ],
      [member, { id: member, version: 1, name: '成员' }],
    ])
  d.joined_group_ids = [g]
  d.public_group_ids = [g]
  return fixture(t, ({ path, body }) => {
    if (path.endsWith('/contacts')) return d
    if (path.includes('/resolve/')) return resolved(path.split('/').pop(), body.items, rows)
  }).then((f) => ({ ...f, g, member, rows }))
}

function failMemberDelete(folder) {
  const file = join(folder, readdirSync(folder)[0], 'client.db')
  const db = new DatabaseSync(file)
  db.exec(
    "CREATE TRIGGER block_member_delete BEFORE DELETE ON group_members BEGIN SELECT RAISE(ABORT, '临时阻止清理'); END",
  )
  db.close()
  return file
}

test('退群后成员订阅立即清空，不依赖新网络响应，重新入群后可恢复', async (t) => {
  const { start, wss, g, rows, member } = await groupFixture(t)
  const connected = once(wss, 'connection'),
    c = await start(),
    [ws] = await connected
  await c.contacts.refresh()
  await c.contacts.listGroupMembers(g)
  const initial = Promise.withResolvers(),
    empty = Promise.withResolvers(),
    restored = Promise.withResolvers()
  const snapshots = []
  const stop = c.contacts.watch(
    { kind: 'members', groupId: g },
    (list) => {
      snapshots.push(list.length)
      if (!list.length) empty.resolve()
      else if (snapshots.length === 1) initial.resolve()
      else restored.resolve()
    },
    empty.reject,
  )
  await initial.promise
  const original = rows.get(g)
  rows.set(g, { id: g, visibility: 'public', version: 2, name: '公开群' })
  push(ws, 'conversation.removed', { conversation_id: g, access_revoked: true })
  await empty.promise
  assert.equal(snapshots.at(-1), 0)
  rows.set(g, { ...original, version: 3, members: roster(member) })
  await c.contacts.refresh()
  await restored.promise
  stop()
  assert.equal(snapshots.at(-1), 1)
})

test('目录替换事务失败时仅隔离已确认失权的群，不影响原有联系人', async (t) => {
  const g = uid(),
    user = uid(),
    d = directory()
  d.joined_group_ids = [g]
  d.user_ids = [user]
  const rows = new Map([
    [g, { id: g, name: '群', version: 1, members: roster(user) }],
    [user, { id: user, name: '甲', version: 1 }],
  ])
  const { start, directory: folder } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/contacts')) return d
    if (path.includes('/resolve/')) return resolved(path.split('/').pop(), body.items, rows)
  })
  const c = await start()
  await c.contacts.refresh()
  await c.contacts.listGroupMembers(g)
  failMemberDelete(folder)
  d.joined_group_ids = []
  d.user_ids = []
  await assert.rejects(c.contacts.refresh(), { code: 'storage' })
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.listUsers())[0].name, '甲')
  assert.equal((await offline.contacts.listGroups({ joined: true })).length, 0)
  await assert.rejects(offline.contacts.getGroup(g), { code: 'offline' })
})

test('删除旧名单失败时，离线重启不恢复已撤销的群权限和资料', async (t) => {
  const { start, wss, g, rows, directory: folder } = await groupFixture(t)
  const connected = once(wss, 'connection'),
    c = await start(),
    [ws] = await connected
  await c.contacts.refresh()
  await c.contacts.getGroup(g)
  const file = failMemberDelete(folder)
  const failed = waitFor(c, 'sync.failed', (d) => d.code === 'storage')
  rows.delete(g)
  push(ws, 'conversation.removed', { conversation_id: g, access_revoked: true })
  await failed
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.getSummary()).joinedGroupCount, 0)
  await assert.rejects(offline.contacts.getGroup(g), (e) =>
    ['offline', 'group_unavailable'].includes(e.code),
  )
  await assert.rejects(offline.contacts.listGroupMembers(g), (e) =>
    ['offline', 'group_unavailable'].includes(e.code),
  )
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM group_members').get().n, 1)
    db.exec('DROP TRIGGER block_member_delete')
  } finally {
    db.close()
  }
  await offline.close()
  const restarted = await start(false)
  assert.equal((await restarted.contacts.getSummary()).joinedGroupCount, 0)
  const repaired = new DatabaseSync(file)
  try {
    assert.equal(repaired.prepare('SELECT count(*) AS n FROM group_members').get().n, 0)
  } finally {
    repaired.close()
  }
})

test('按 ID 确认降为公开资料时即使事务失败，也不能保留原名单', async (t) => {
  const { start, g, rows, directory: folder } = await groupFixture(t)
  const c = await start()
  await c.contacts.refresh()
  await c.contacts.getGroup(g)
  failMemberDelete(folder)
  rows.set(g, { id: g, name: '公开群', visibility: 'public', version: 2 })
  await assert.rejects(c.contacts.getGroup(g, { refresh: true }), { code: 'storage' })
  await c.setOnline(false)
  assert.equal((await c.contacts.getSummary()).joinedGroupCount, 0)
  await assert.rejects(c.contacts.getGroup(g), { code: 'offline' })
  await c.close()
  const offline = await start(false)
  await assert.rejects(offline.contacts.getGroup(g), { code: 'offline' })
})

test('撤权清理失败后本地自动重试，无需联网或重启', async (t) => {
  const { start, wss, g, rows, directory: folder } = await groupFixture(t)
  const connected = once(wss, 'connection'),
    c = await start(),
    [ws] = await connected
  await c.contacts.refresh()
  await c.contacts.getGroup(g)
  const file = failMemberDelete(folder)
  const failed = waitFor(c, 'sync.failed', (e) => e.id === g && e.marked === true)
  const repaired = waitFor(c, 'profiles.cleaned', (e) => e.id === g)
  rows.delete(g)
  push(ws, 'conversation.removed', { conversation_id: g, access_revoked: true })
  await failed
  await c.setOnline(false)
  const db = new DatabaseSync(file)
  try {
    db.exec('DROP TRIGGER block_member_delete')
    await repaired
    assert.equal(db.prepare('SELECT count(*) AS n FROM group_members').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM groups').get().n, 0)
  } finally {
    db.close()
  }
})

test('群成员被移除后立即清理名单和私有资料，不触发目录拉取', async (t) => {
  const group = uid(),
    user = uid(),
    d = directory()
  d.joined_group_ids = [group]
  d.public_group_ids = [group]
  const rows = new Map([
    [
      group,
      {
        id: group,
        name: '公开群',
        version: 1,
        visibility: 'public',
        members: roster(user),
        announcement: '内部',
      },
    ],
  ])
  const { start, wss, requests } = await fixture(t, ({ path, body }) => {
    if (path.endsWith('/contacts')) return d
    if (path.endsWith('/groups')) return resolved('groups', body.items, rows)
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  await c.contacts.refresh()
  assert.equal((await c.contacts.getGroup(group)).announcement, '内部')
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === group)
  push(ws, 'conversation.removed', { conversation_id: group, access_revoked: true })
  await invalid
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.listGroups({ joined: true })).length, 0)
  const visible = await offline.contacts.listGroups({ visibility: 'public' })
  assert.equal(visible.length, 1)
  assert.equal(visible[0].announcement, undefined)
  await assert.rejects(offline.contacts.listGroupMembers(group), { code: 'offline' })
  assert.equal(requests.filter((r) => r.path === '/v2/sync/contacts').length, 1)
})

test('同批应用请求只拒绝失权 ID，目录用户增删不应取消其他应用请求', async (t) => {
  const a = uid(),
    b = uid(),
    data = directory()
  data.app_ids = [a, b]
  const rows = new Map([
    [a, { id: a, name: 'A', version: 1 }],
    [b, { id: b, name: 'B', version: 1 }],
  ])
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { start, wss } = await fixture(t, async ({ path, body }) => {
    if (path.endsWith('/contacts')) return data
    if (path.endsWith('/apps')) {
      const result = resolved('apps', body.items, rows)
      started.resolve()
      await release.promise
      return result
    }
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    [ws] = await socket
  await c.contacts.refresh()
  const first = c.contacts.getApp(a).catch((e) => e.code),
    second = c.contacts.getApp(b)
  await started.promise
  data.user_ids = [uid()]
  await c.contacts.refresh()
  const invalid = waitFor(c, 'profiles.invalidated', (e) => e.id === a)
  push(ws, 'contact.directory.updated', { scope: 'apps', app_id: a })
  await invalid
  release.resolve()
  assert.equal(await first, 'stale_profile')
  assert.equal((await second).name, 'B')
  rows.delete(a)
  assert.deepEqual(
    (await c.contacts.listApps()).map((r) => r.id),
    [b],
  )
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.getApp(b)).name, 'B')
  await assert.rejects(offline.contacts.getApp(a), { code: 'offline' })
})
