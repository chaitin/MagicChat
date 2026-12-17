import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'

test('同轮查询去重、延期重试、版本复用；重启只恢复资料，不恢复在线状态', async (t) => {
  const [a, b] = [uid(), uid()]
  let calls = 0
  const { start } = await fixture(t, ({ path, body }) => {
    if (!path.endsWith('/users')) return
    calls++
    const deferred = calls === 1 ? [b] : []
    const users = body.items
      .filter((v) => v.version === undefined && !deferred.includes(v.id))
      .map(({ id }) => ({ id, name: '同事', online: true, version: 0 }))
    return {
      users,
      deferred,
      removed: [],
      unchanged: body.items.filter((v) => v.version === 0).map((v) => v.id),
    }
  })
  const c = await start()
  const [x, y, z] = await Promise.all([c.contacts.getUser(a), c.contacts.getUser(a), c.contacts.getUser(b)])
  assert.deepEqual(x, y)
  assert.equal(z.id, b)
  assert.equal(calls, 2)
  assert.equal((await c.contacts.getUser(a)).online, undefined)
  assert.equal((await c.presence.get('user', a)).online, true)
  assert.equal(calls, 2)
  assert.equal((await c.contacts.getUser(a, { refresh: true })).version, 0)
  assert.equal(calls, 3)
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.getUser(a)).online, undefined)
  assert.equal((await offline.presence.get('user', a)).online, null)
  assert.equal(calls, 3)
  await assert.rejects(offline.contacts.getUser(uid()), { code: 'offline' })
})

test('群名单按类型与角色恢复，权限降级清理旧名单', async (t) => {
  const g = uid(),
    u = uid(),
    app = uid()
  let directory = false
  const members = {
    user: { owner: [u], admin: [], member: [] },
    app: { owner: [], admin: [], member: [app] },
  }
  const { start } = await fixture(t, ({ path }) =>
    path.endsWith('/groups')
      ? {
          groups: [
            { id: g, version: 2, name: '群', ...(directory ? {} : { members, announcement: '群内' }) },
          ],
          unchanged: [],
          removed: [],
          deferred: [],
        }
      : undefined,
  )
  let c = await start()
  assert.deepEqual((await c.contacts.getGroup(g))?.members ?? null, members)
  await c.close()
  c = await start()
  assert.deepEqual((await c.contacts.getGroup(g))?.members ?? null, members)
  directory = true
  const downgraded = await c.contacts.getGroup(g, { refresh: true })
  assert.equal(downgraded.members, undefined)
  assert.equal(downgraded.announcement, undefined)
  await c.close()
  c = await start(false)
  assert.equal((await c.contacts.getGroup(g))?.members ?? null, null)
})

test('共享请求的取消互不影响，多个批次不超过单次请求上限', async (t) => {
  const { start, requests } = await fixture(t, ({ path, body }) =>
    path.endsWith('/apps')
      ? { apps: body.items.map(({ id }) => ({ id, version: 1 })), removed: [], deferred: [], unchanged: [] }
      : undefined,
  )
  const c = await start()
  const ids = Array.from({ length: 101 }, uid)
  const abort = new AbortController()
  const one = c.contacts.getApp(ids[0], { signal: abort.signal })
  const all = c.contacts.getApps(ids)
  abort.abort()
  await assert.rejects(one, { code: 'cancelled' })
  assert.deepEqual(
    (await all).map((a) => a.id),
    ids,
  )
  assert.deepEqual(
    requests.filter((x) => x.path.endsWith('/apps')).map((x) => x.body.items.length),
    [100, 1],
  )
})
