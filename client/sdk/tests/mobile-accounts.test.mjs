import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createAccountManager } from '../dist/hosts/mobile.js'

const server = { serverId: 'one', serverUrl: 'https://mobile.example.test' }
function fixture() {
  const rows = new Map(),
    engines = [],
    forgotten = []
  const bridge = {
    async accountKey({ serverId, serverUrl, userId }) {
      return createHash('sha256')
        .update([serverId, serverUrl + '/api/client', userId].join('\n'))
        .digest('hex')
    },
    async listAccounts() {
      return JSON.stringify([...rows.values()])
    },
    async loadAccount(key) {
      return rows.has(key) ? JSON.stringify(rows.get(key)) : null
    },
    async saveAccount(key, metadata) {
      assert.doesNotMatch(metadata, /token|session|password/)
      rows.set(key, JSON.parse(metadata))
    },
    async removeAccount(key, forget) {
      if (forget) forgotten.push(key)
      rows.delete(key)
    },
    openEngine(target, session, output) {
      const emit = (frame) => output(JSON.stringify(frame))
      const engine = { target, session, emit, calls: [], closing: Promise.withResolvers() }
      engines.push(engine)
      emit({ t: 'ready', value: { closeAck: true } })
      return {
        post(raw) {
          const { id, op, args } = JSON.parse(raw)
          engine.calls.push([op, args])
          if (op === 'online' && bridge.failOnline) return emit({ t: 'reply', id, error: 'network' })
          if (op === 'account.verify') {
            if (bridge.reject) return emit({ t: 'reply', id, error: 'network' })
            return emit({ t: 'reply', id, value: profile(target.userId) })
          }
          emit({ t: 'reply', id, value: null, error: op === 'logout' ? bridge.logoutError : undefined })
        },
        close() {
          engine.closing.resolve()
          if (!engine.hold) emit({ t: 'closed' })
        },
      }
    },
  }
  function profile(id) {
    return { id, name: '甲', nickname: '', email: 'a@example.org', avatar: '', phone: '' }
  }
  async function seed(userId = randomUUID(), url = server.serverUrl) {
    const target = { ...server, serverUrl: url, userId }
    const key = await bridge.accountKey(target)
    rows.set(key, { ...target, user: profile(userId), key, lastUsedAt: 1 })
    return key
  }
  return { rows, bridge, engines, forgotten, profile, seed, manager: createAccountManager({ bridge }) }
}

test('上线失败不会改变重启后的默认账号', async () => {
  const { manager, seed, bridge } = fixture()
  const first = await seed(),
    second = await seed()
  await manager.restore(first)
  bridge.failOnline = true
  await assert.rejects(manager.switchTo(second), { code: 'network' })
  const reopened = createAccountManager({ bridge })
  assert.equal((await reopened.restore(undefined, { online: false })).account.key, first)
  await reopened.close()
})

test('移动端跨服同用户切换：离线恢复不传凭据，旧账号关闭确认前新账号不上线', async () => {
  const { manager, seed, engines, rows, bridge } = fixture()
  const uid = randomUUID(),
    first = await seed(uid),
    second = await seed(uid, 'https://other.example.test')
  const active = await manager.restore(first, { online: false })
  assert.equal(engines[0].session, null)
  assert.deepEqual(
    engines[0].calls.map(([op]) => op),
    ['start'],
  )
  engines[0].hold = true
  const pending = manager.switchTo(second)
  await engines[0].closing.promise
  assert.deepEqual(
    engines[1].calls.map(([op]) => op),
    ['start', 'account.verify'],
  )
  engines[0].emit({ t: 'closed' })
  assert.equal((await pending).account.key, second)
  assert.equal(engines[1].calls.at(-1)[0], 'online')
  await assert.rejects(active.client.reconnect(), { code: 'closed' })
  await manager.close()
  assert.equal(rows.size, 2)
  const reopened = createAccountManager({ bridge })
  assert.equal((await reopened.restore()).account.key, second)
  await reopened.close()
})

test('身份验证失败仍保留原账号；无效索引禁止打开引擎', async () => {
  const { manager, seed, engines, rows, bridge } = fixture()
  const first = await seed(),
    second = await seed()
  await manager.restore(first)
  bridge.reject = true
  await assert.rejects(manager.switchTo(second), { code: 'network' })
  assert.equal(manager.current().account.key, first)
  rows.get(second).serverUrl = 'https://wrong.example.org'
  await assert.rejects(manager.restore(second, { online: false }), { code: 'account_mismatch' })
  assert.equal(engines.length, 2)
  await manager.close()
  assert.deepEqual(
    (await manager.list()).map((a) => a.key),
    [first],
  )
  bridge.listAccounts = async () => {
    throw Error('列表不可用')
  }
  await assert.rejects(manager.list(), { code: 'storage' })
  assert.equal((await manager.restore(first, { online: false })).account.key, first)
  await manager.close()
})

test('原生登录只在第一次打开时交付凭据，资料更新、失效和退出不串号', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => {
    throw Error('不支持静态超时')
  })
  t.mock.method(AbortSignal, 'any', () => {
    throw Error('不支持信号合并')
  })
  t.mock.method(globalThis, 'TextEncoder', () => {
    throw Error('不支持编码器')
  })
  const { manager, profile, seed, engines, rows, forgotten, bridge } = fixture()
  const other = await seed(),
    user = profile(randomUUID())
  const expiry = new Date(Date.now() + 3600000).toISOString()
  const mobile_session = {
    token: 'access',
    refresh_token: 'refresh',
    expires_at: expiry,
    refresh_expires_at: expiry,
    refresh_absolute_expires_at: expiry,
  }
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({ success: true, data: url.endsWith('/login') ? { user, mobile_session } : { user } }),
  }))
  const { account } = await manager.login(
    { ...server, email: user.email, password: 'test' },
    new AbortController().signal,
  )
  assert.deepEqual(JSON.parse(engines[0].session), mobile_session)
  const old = manager.current().client
  await assert.rejects(manager.login({ ...server, email: user.email, password: 'test' }), {
    code: 'account_busy',
  })
  assert.equal(manager.current().client, old)
  assert.equal(engines.length, 1)
  assert.equal('session' in account, false)
  engines[0].emit({ t: 'event', name: 'account.changed', data: { ...user, name: '乙', token: 'not-public' } })
  await Promise.resolve()
  assert.equal((await manager.list())[0].user.name, '乙')
  assert.equal('token' in manager.current().account.user, false)
  engines[0].emit({ t: 'event', name: 'auth.expired', data: null })
  await Promise.resolve()
  assert.equal(manager.current(), null)
  assert.deepEqual(
    (await manager.list()).map((a) => a.key),
    [other],
  )
  await manager.switchTo(other)
  bridge.logoutError = 'offline'
  await assert.rejects(manager.logout(), { code: 'offline' })
  assert.deepEqual(forgotten, [account.key, other])
  assert.equal(rows.size, 0)
})

test('仅本地移除等待关闭，不调用远程注销；拒绝非 HTTPS 登录', async () => {
  const { manager, seed, engines, forgotten } = fixture()
  await assert.rejects(
    manager.login({ ...server, serverUrl: 'http://localhost', email: 'a@example.org', password: 'test' }),
    { code: 'invalid_server' },
  )
  const key = await seed()
  await manager.restore(key, { online: false })
  await manager.remove(key)
  assert.equal(manager.current(), null)
  assert.deepEqual(forgotten, [key])
  assert.equal(
    engines[0].calls.some(([op]) => op === 'logout'),
    false,
  )
})
