import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createClient } from '../dist/typescript/index.js'
import { fixture, uid, waitFor } from './fixture.mjs'

function push(ws, name, payload = {}) {
  ws.send(
    JSON.stringify({
      v: 2,
      kind: 'event',
      stream: name === 'system.ready' ? 'system' : 'ephemeral',
      event: name,
      payload,
    }),
  )
}
async function ready(c, socket) {
  const [ws] = await socket
  const done = waitFor(c, 'connection.changed', (state) => state === 'ready')
  push(ws, 'system.ready')
  await done
  return ws
}
function watch(client, kind, id) {
  const values = [],
    first = Promise.withResolvers()
  const stop = client.presence.watch(
    kind,
    id,
    ({ online }) => {
      values.push(online)
      if (online !== null) first.resolve(online)
    },
    first.reject,
  )
  return { values, stop, first: first.promise }
}

test('关闭实例时不向旧订阅发布在途初值或关闭错误', async () => {
  const userId = uid()
  const client = await createClient({
    userId,
    serverId: 'test',
    serverUrl: 'https://example.test',
    host: async (_, receive) => ({
      post(frame) {
        if (frame.op === 'start') receive({ t: 'reply', id: frame.id, value: { userId } })
      },
      close() {},
    }),
  })
  await client.start()
  const calls = []
  const stop = client.presence.watch(
    'user',
    uid(),
    (v) => calls.push(v.online),
    (e) => calls.push(e.code),
  )
  await client.close()
  stop()
  stop()
  assert.deepEqual(calls, [])
})

test('可见应用超过单批上限时分批，每个 ID 请求一次，过程中不查询通讯录', { timeout: 15000 }, async (t) => {
  const ids = Array.from({ length: 115 }, uid),
    batches = []
  const { start, requests } = await fixture(t, ({ path, body }) => {
    if (!path.endsWith('/apps')) return
    const ids = body.items.map((item) => item.id)
    batches.push(ids)
    return {
      apps: ids.map((id) => ({ id, version: 1, name: '合成应用', online: false })),
      unchanged: [],
      removed: [],
      deferred: [],
    }
  })
  const c = await start()
  const handles = ids.flatMap((id) => [watch(c, 'app', id), watch(c, 'app', id)])
  const values = await Promise.all(handles.map((h) => h.first))
  handles.forEach((h) => h.stop())
  assert.ok(values.every((value) => value === false))
  assert.ok(batches.length >= 2 && batches.every((batch) => batch.length <= 100))
  assert.deepEqual(batches.flat().sort(), ids.slice().sort())
  assert.ok(!requests.some((r) => r.path.endsWith('/contacts')))
})

test(
  '重启后资料未变，在线订阅只补齐当前用户和应用；同对象去重，缓存和离线读取不发请求',
  { timeout: 15000 },
  async (t) => {
    const users = [uid(), uid(), uid()],
      apps = [uid(), uid()]
    const directory = {
      user_ids: users,
      app_ids: apps,
      owned_app_ids: [],
      joined_group_ids: [],
      public_group_ids: [],
    }
    const calls = []
    const { start, wss, requests } = await fixture(t, ({ path, body }) => {
      if (path === '/v2/sync/contacts') return directory
      if (!path.startsWith('/v2/resolve/')) return
      const kind = path.split('/').at(-1)
      calls.push({ kind, items: body.items })
      return {
        [kind]: body.items
          .filter((item) => item.version === undefined)
          .map(({ id }) => ({ id, version: 1, name: '合成成员', online: id === users[0] })),
        unchanged: body.items.filter((item) => item.version === 1).map((item) => item.id),
        removed: [],
        deferred: [],
      }
    })
    let c = await start()
    await c.contacts.refresh()
    await Promise.all([c.contacts.listUsers(), c.contacts.listApps()])
    await c.close()
    const socket = once(wss, 'connection')
    c = await start()
    await ready(c, socket)
    await c.contacts.refresh()
    await Promise.all([c.contacts.listUsers(), c.contacts.listApps()])
    assert.ok(calls.slice(-2).every((batch) => batch.items.every((x) => x.version === 1)))
    calls.length = 0
    assert.equal((await c.presence.get('user', users[0])).online, null)
    assert.equal(calls.length, 0)
    const a = watch(c, 'user', users[0]),
      again = watch(c, 'user', users[0].toUpperCase()),
      b = watch(c, 'user', users[1]),
      app = watch(c, 'app', apps[0])
    const gone = watch(c, 'user', users[2])
    gone.stop()
    assert.deepEqual(await Promise.all([a.first, again.first, b.first, app.first]), [
      true,
      true,
      false,
      false,
    ])
    assert.deepEqual(a.values, [null, true])
    assert.deepEqual(again.values, [null, true])
    assert.deepEqual(gone.values, [])
    assert.equal(calls.length, 2)
    assert.deepEqual(
      calls
        .find((x) => x.kind === 'users')
        .items.map((i) => i.id)
        .sort(),
      users.slice(0, 2).sort(),
    )
    assert.deepEqual(calls.find((x) => x.kind === 'apps').items, [{ id: apps[0] }])
    assert.ok(calls.every((batch) => batch.items.every((x) => x.version === undefined)))
    const cached = watch(c, 'user', users[1])
    assert.equal(await cached.first, false)
    assert.deepEqual(cached.values, [false])
    cached.stop()
    b.stop()
    app.stop()
    again.stop()
    await c.setOnline(false)
    assert.equal(a.values.at(-1), null)
    const off = watch(c, 'app', apps[1])
    await c.contacts.getSummary()
    assert.deepEqual(off.values, [null])
    off.stop()
    const restored = waitFor(c, 'presence.changed', (e) => e.id === users[0] && e.online === true)
    const next = once(wss, 'connection')
    await c.setOnline(true)
    await ready(c, next)
    await restored
    assert.deepEqual(a.values, [null, true, null, true])
    a.stop()
    assert.equal(calls.length, 3)
    assert.deepEqual(calls.at(-1), { kind: 'users', items: [{ id: users[0] }] })
    assert.equal(requests.filter((r) => r.path === '/v2/sync/contacts').length, 2)
  },
)

test(
  '订阅收到未知首值后立即移出可见区，批量派发前剔除该用户，不取消其他订阅',
  { timeout: 15000 },
  async (t) => {
    const visible = uid(),
      gone = uid(),
      posted = []
    const { start } = await fixture(t, ({ path, body }) => {
      if (!path.endsWith('/users')) return
      posted.push(...body.items.map((i) => i.id))
      return {
        users: body.items.map(({ id }) => ({ id, name: '用户', version: 1, online: true })),
        unchanged: [],
        deferred: [],
        removed: [],
      }
    })
    const c = await start(),
      initial = Promise.withResolvers()
    const off = c.presence.watch('user', gone, (v) => initial.resolve(v.online))
    const keep = watch(c, 'user', visible)
    assert.equal(await initial.promise, null)
    off()
    assert.equal(await keep.first, true)
    keep.stop()
    assert.deepEqual(posted, [visible])
  },
)

test('补查中收到更晚的实时状态时不允许旧响应覆盖；已经退订的不再通知', { timeout: 15000 }, async (t) => {
  const id = uid(),
    reached = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { start, wss } = await fixture(t, async ({ path }) => {
    if (!path.endsWith('/users')) return
    reached.resolve()
    await release.promise
    return {
      users: [{ id, version: 1, name: '甲', online: false }],
      unchanged: [],
      removed: [],
      deferred: [],
    }
  })
  const socket = once(wss, 'connection'),
    c = await start(),
    ws = await ready(c, socket)
  const current = watch(c, 'user', id),
    left = watch(c, 'user', id)
  try {
    await reached.promise
    left.stop()
    const done = waitFor(c, 'profiles.changed', (v) => v.ids.includes(id))
    push(ws, 'user.presence.updated', { user_id: id, online: true })
    assert.equal(await current.first, true)
    release.resolve()
    await done
    assert.deepEqual(current.values, [null, true])
    assert.deepEqual(left.values, [null])
    assert.equal((await c.presence.get('user', id)).online, true)
  } finally {
    release.resolve()
    current.stop()
    left.stop()
  }
})

test('重连后先收到新连接的推送，旧批次收尾和共享的资料校准都不能覆盖它', { timeout: 15000 }, async (t) => {
  const id = uid(),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  let calls = 0
  const { start, wss } = await fixture(t, async ({ path }) => {
    if (!path.endsWith('/users')) return
    const version = ++calls
    if (version === 1) {
      entered.resolve()
      await release.promise
    }
    return { users: [{ id, name: '甲', version, online: false }], unchanged: [], removed: [], deferred: [] }
  })
  const socket = once(wss, 'connection'),
    c = await start()
  await ready(c, socket)
  const current = watch(c, 'user', id)
  try {
    await entered.promise
    const opened = once(wss, 'connection')
    await c.reconnect()
    const ws = await ready(c, opened)
    const profile = c.contacts.getUser(id, { full: true })
    push(ws, 'user.presence.updated', { user_id: id, online: true })
    assert.equal(await current.first, true)
    release.resolve()
    assert.equal((await profile).version, 2)
    assert.equal((await c.presence.get('user', id)).online, true)
    assert.equal(calls, 2)
    assert.ok(!current.values.includes(false))
  } finally {
    release.resolve()
    current.stop()
  }
})

test('离线订阅和补查失败保留未知，不做循环查询，重新连接后再校准', { timeout: 15000 }, async (t) => {
  const id = uid(),
    failed = Promise.withResolvers()
  let count = 0
  const { start, wss } = await fixture(t, ({ path }) => {
    if (!path.endsWith('/apps')) return
    if (++count === 1) return { statusCode: 503, code: 'network' }
    return {
      apps: [{ id, name: '应用', online: true, version: 1 }],
      unchanged: [],
      removed: [],
      deferred: [],
    }
  })
  const c = await start(false),
    seen = []
  const stop = c.presence.watch(
    'app',
    id,
    (v) => seen.push(v.online),
    (e) => failed.resolve(e.code),
  )
  await c.presence.get('app', id)
  assert.equal(count, 0)
  assert.deepEqual(seen, [null])
  const first = once(wss, 'connection')
  await c.setOnline(true)
  const ws = await ready(c, first)
  assert.equal(await failed.promise, 'network')
  assert.deepEqual(seen, [null])
  assert.equal((await c.presence.get('app', id)).online, null)
  assert.equal(count, 1)
  const next = once(wss, 'connection'),
    connected = waitFor(c, 'presence.changed', (v) => v.id === id)
  ws.close()
  await ready(c, next)
  await connected
  assert.equal(count, 2)
  assert.equal(seen.at(-1), true)
  stop()
})
