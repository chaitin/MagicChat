import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const managed = (extra = {}) => ({
  id: uid(),
  name: '测试应用',
  avatar: '',
  description: '说明',
  visibility: 'creator',
  user_ids: [],
  enabled: true,
  connection_status: 'offline',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...extra,
})

const directory = (ids = []) => ({
  user_ids: [],
  joined_group_ids: [],
  public_group_ids: [],
  app_ids: ids,
  owned_app_ids: ids,
})

test('应用创建、部分修改和密钥重置仅更新公开资料，停用和删除移除目录，重启不恢复密钥', async (t) => {
  const peer = uid(),
    key = 'private-' + uid(),
    fresh = 'other-' + uid(),
    app = managed(),
    changes = []
  const {
    start,
    requests,
    userId,
    directory: root,
  } = await fixture(t, ({ path, method, body }) => {
    if (path === '/v2/sync/contacts') return directory()
    if (path === '/apps' && method === 'POST') {
      Object.assign(app, body)
      return { app, connection_secret: key }
    }
    if (path === '/apps/' + app.id && method === 'PATCH') {
      Object.assign(app, body)
      return { app, connection_secret: key }
    }
    if (path.endsWith('/regenerate')) return { app, connection_secret: fresh }
    if (path.endsWith('/disable') || path.endsWith('/enable')) {
      app.enabled = path.endsWith('/enable')
      app.connection_status = app.enabled ? 'offline' : 'disabled'
      return { app }
    }
    if (method === 'DELETE') return {}
    return { statusCode: 400, code: 'unexpected' }
  })
  const c = await start()
  c.subscribe((e) => changes.push(e))
  await c.contacts.refresh()
  const created = await c.apps.create({
    name: '  机器人  ',
    visibility: 'restricted',
    userIds: [peer, userId, peer],
    description: '测试',
  })
  assert.equal(created.connectionSecret, key)
  assert.equal(created.syncPending, false)
  assert.deepEqual(requests.at(-1).body, {
    name: '机器人',
    description: '测试',
    visibility: 'restricted',
    user_ids: [peer],
  })
  assert.equal((await c.contacts.listApps({ owner: 'me' }))[0].id, app.id)
  const changed = await c.apps.update(app.id, { name: '新名称' })
  assert.deepEqual(requests.at(-1).body, { name: '新名称' })
  assert.equal(changed.connectionSecret, undefined)
  assert.deepEqual(changed.app.userIds, [peer])
  assert.equal((await c.apps.regenerateSecret(app.id)).connectionSecret, fresh)
  const profile = await c.contacts.getApp(app.id)
  assert.equal(profile.name, '新名称')
  assert.equal(profile.userIds, undefined)
  assert.equal(requests.filter((r) => r.path === '/v2/sync/contacts').length, 1)
  assert.equal(changes.filter((e) => e.name === 'app.changed').length, 3)
  for (const v of [key, fresh, peer]) assert.ok(!JSON.stringify(changes).includes(v))
  await c.close()
  const bytes = readFileSync(join(root, readdirSync(root)[0], 'client.db'))
  for (const v of [key, fresh, peer]) assert.ok(!bytes.includes(v))
  const second = await start(false)
  assert.equal((await second.contacts.getApp(app.id)).name, '新名称')
  await second.setOnline(true)
  await second.apps.setEnabled(app.id, false)
  assert.deepEqual(await second.contacts.listApps(), [])
  await second.apps.setEnabled(app.id, true)
  assert.equal((await second.contacts.getSummary()).ownedAppCount, 1)
  assert.deepEqual(await second.apps.delete(app.id), { id: app.id, syncPending: false })
  await second.close()
  const third = await start(false)
  assert.deepEqual(await third.contacts.listApps(), [])
})

test('拒绝非法参数，失败不重放创建和密钥重置，离线不执行管理请求', async (t) => {
  const { start, requests } = await fixture(t, () => ({ statusCode: 503 }))
  const c = await start(),
    app = uid()
  for (const [input, code] of [
    [{ name: '  ' }, 'invalid_app_name'],
    [{ name: '字'.repeat(121) }, 'invalid_app_name'],
    [{ name: '工具', description: '字'.repeat(2001) }, 'invalid_app_description'],
    [{ name: '工具', visibility: 'bad' }, 'invalid_app_visibility'],
    [{ name: '工具', userIds: [app, 'bad'] }, 'invalid_app_users'],
    [{ name: '工具', userIds: Array(501).fill(app) }, 'invalid_app_users'],
  ])
    await assert.rejects(c.apps.create(input), { code })
  await assert.rejects(c.apps.update(app, {}), { code: 'invalid_arguments' })
  await assert.rejects(c.apps.delete('../bad'), { code: 'invalid_id' })
  assert.equal(requests.length, 0)
  await assert.rejects(c.apps.create({ name: '机器人' }), { code: 'network' })
  await assert.rejects(c.apps.regenerateSecret(app), { code: 'network' })
  await c.setOnline(false)
  await assert.rejects(c.apps.delete(app), { code: 'offline' })
  assert.equal(requests.length, 2)
  assert.deepEqual(await c.messages.pending(), [])
})

test('早到的目录请求和迟到的应用资料都不能覆盖当前管理结果', async (t) => {
  const app = managed(),
    started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    reading = Promise.withResolvers(),
    finish = Promise.withResolvers()
  const { start } = await fixture(t, async ({ path, method, userId }) => {
    if (path === '/v2/sync/contacts') {
      started.resolve()
      await release.promise
      return directory()
    }
    if (path === '/apps') return { app, connection_secret: 'test-only' }
    if (method === 'PATCH') return { app: { ...app, name: '已更新' } }
    if (path === '/v2/resolve/apps') {
      reading.resolve()
      await finish.promise
      return {
        apps: [{ id: app.id, name: '旧名字', creator_user_id: userId, version: 1 }],
        removed: [],
        unchanged: [],
        deferred: [],
      }
    }
  })
  const c = await start()
  const snapshot = c.contacts.refresh()
  await started.promise
  await c.apps.create({ name: app.name })
  release.resolve()
  assert.equal((await snapshot).ownedAppCount, 1)
  const earlier = c.contacts.getApp(app.id, { refresh: true }).catch((e) => e.code)
  await reading.promise
  await c.apps.update(app.id, { name: '已更新' })
  finish.resolve()
  assert.equal(await earlier, 'stale_profile')
  assert.equal((await c.contacts.getApp(app.id)).name, '已更新')
})
test('应用管理详情与密钥分离：列表含已停用项，普通查询、订阅与磁盘中不包含密钥', async (t) => {
  const secret = 'test-only-' + uid(),
    app = managed({ connection_secret: secret }),
    other = managed({ enabled: false, connection_status: 'disabled' })
  const { start, requests, directory } = await fixture(t, ({ path }) => {
    if (path === '/apps') return { apps: [app, other] }
    if (path === '/apps/' + app.id) return { app, connection_secret: secret }
    if (path === '/apps/' + other.id) return { app, connection_secret: secret }
    return { statusCode: 403, code: 'forbidden' }
  })
  const c = await start(),
    events = []
  c.subscribe((e) => events.push(e))
  const list = await c.apps.listOwned()
  assert.equal(list.length, 2)
  assert.equal(list[1].connectionStatus, 'disabled')
  const detail = await c.apps.get(app.id)
  assert.deepEqual(detail, list[0])
  assert.ok(!JSON.stringify(list).includes(secret))
  const result = await c.apps.getCredentials(app.id)
  assert.deepEqual(result.app, detail)
  assert.equal(result.connectionSecret, secret)
  await assert.rejects(c.apps.getCredentials(other.id), { code: 'bad_response' })
  await assert.rejects(c.apps.get(uid()), { code: 'forbidden' })
  await assert.rejects(c.request({ method: 'GET', path: '/apps/' + app.id }), {
    code: 'request_not_allowed',
  })
  assert.ok(!JSON.stringify(events).includes(secret))
  await c.setOnline(false)
  await assert.rejects(c.apps.getCredentials(app.id), { code: 'offline' })
  assert.equal(requests.length, 5)
  await c.close()
  assert.ok(!readFileSync(join(directory, readdirSync(directory)[0], 'client.db')).includes(secret))
})
