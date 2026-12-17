import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'

test('万人目录与万人群：批量解析、分块恢复、离线搜索和完整成员列表', { timeout: 30000 }, async (t) => {
  const users = Array.from({ length: 10000 }, uid),
    group = uid()
  const members = {
    user: { owner: [users[0]], admin: [users[1]], member: users.slice(2) },
    app: { owner: [], admin: [], member: [] },
  }
  const names = new Map(users.map((id, i) => [id, '成员' + String(i).padStart(5, '0')]))
  const batches = []
  const { start, requests } = await fixture(t, ({ path, body }) => {
    if (path === '/v2/sync/contacts')
      return {
        user_ids: users,
        joined_group_ids: [group],
        public_group_ids: [],
        app_ids: [],
        owned_app_ids: [],
      }
    const base = { removed: [], unchanged: [], deferred: [] }
    if (path.endsWith('/groups'))
      return { ...base, groups: [{ id: group, version: 1, name: '大群', members, visibility: 'private' }] }
    if (path.endsWith('/users')) {
      batches.push(body.items.length)
      return {
        ...base,
        users: body.items
          .filter((i) => i.version == null)
          .map(({ id }) => ({ id, name: names.get(id), version: 1 })),
        unchanged: body.items.filter((i) => i.version != null).map((i) => i.id),
      }
    }
  })
  const at = performance.now(),
    c = await start()
  await c.contacts.refresh()
  const all = await c.contacts.listUsers()
  assert.equal(all.length, 10000)
  assert.equal(all.at(-1).id, users.at(-1))
  assert.equal((await c.contacts.listGroupMembers(group, { role: 'member' })).length, 9998)
  assert.ok(batches.length >= 20 && batches.every((size) => size <= 500))
  const loaded = performance.now()
  await c.close()
  const before = performance.now(),
    offline = await start(false),
    ready = performance.now(),
    count = requests.length
  const last = await offline.contacts.listGroupMembers(group)
  assert.equal(last.at(-1).id, users.at(-1))
  assert.equal(last.length, 10000)
  assert.equal((await offline.contacts.search({ keyword: '成员09999' }))[0].id, users.at(-1))
  assert.equal(requests.length, count)
  t.diagnostic(
    '首次补全 ' +
      Math.round(loaded - at) +
      ' ms，重启恢复 ' +
      Math.round(ready - before) +
      ' ms，离线成员列表和搜索 ' +
      Math.round(performance.now() - ready) +
      ' ms',
  )
})
