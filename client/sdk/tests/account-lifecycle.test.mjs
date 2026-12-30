import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { manage } from '../dist/hosts/common/accounts.js'

// 同一套脚本分别驱动平台保存凭据、原生保管凭据两种模式。所有事件均为合成帧。
function fixture(nativeVault) {
  const rows = new Map(),
    engines = [],
    forgotten = [],
    removed = []
  const seed = () => {
    const userId = randomUUID(),
      key = randomUUID().replaceAll('-', '').repeat(2)
    rows.set(key, {
      key,
      serverId: 'test',
      serverUrl: 'https://example.test',
      userId,
      user: { id: userId, name: '合成账号' },
      lastUsedAt: 1,
    })
    return key
  }
  const store = {
    nativeVault,
    list: async () => [...rows.values()],
    async load(key) {
      if (!rows.has(key)) throw Object.assign(Error('account_not_found'), { code: 'account_not_found' })
      return structuredClone(rows.get(key))
    },
    async save(record) {
      rows.set(record.key, structuredClone(record))
    },
    async remove(key) {
      removed.push(key)
      rows.delete(key)
    },
    async forget(key) {
      forgotten.push(key)
      rows.delete(key)
    },
    host: (record, _, change) => async (_, emit) => {
      const engine = { emit, change, calls: [], closed: 0, closing: Promise.withResolvers() }
      engines.push(engine)
      return {
        post({ id, op }) {
          engine.calls.push(op)
          if (op === 'logout' && !nativeVault) void change(null)
          const value = op === 'account.verify' ? record.user : null
          if (op === 'account.verify' && store.verify) return store.verify(engine, id, value)
          queueMicrotask(() => emit({ t: 'reply', id, value }))
        },
        async close() {
          engine.closed++
          engine.closing.resolve()
          await engine.release?.promise
        },
      }
    },
  }
  return { manager: manage(store), store, seed, engines, rows, forgotten, removed }
}

const expired = { t: 'event', name: 'auth.expired', data: null }
const failed = (data) => ({ t: 'event', name: 'sync.failed', data: { code: 'storage', ...data } })
const fatal = { t: 'fatal', error: 'worker_failure' }
test('桌面：仅传输层清除凭据也会停用实例；晚到失效通知与旧轮换不能清掉重登的同账号', async () => {
  const { manager, seed, engines, rows, removed } = fixture(false)
  const key = seed(),
    first = await manager.restore(key),
    saved = structuredClone(rows.get(key))
  const old = engines[0]
  const events = []
  first.client.subscribe((e) => {
    if (e.name === 'auth.expired') events.push(manager.current() === null)
  })
  await old.change(null)
  assert.deepEqual(events, [true])
  await assert.rejects(first.client.reconnect(), { code: 'unauthorized' })
  await manager.list()
  assert.equal(old.closed, 1)
  rows.set(key, saved)
  const reopened = await manager.restore(key)
  old.emit(expired)
  await assert.rejects(old.change(null), { code: 'closed' })
  assert.equal(manager.current()?.client, reopened.client)
  assert.deepEqual(removed, [key])
  await manager.close()
})

test('桌面：正常关闭重开后不接受旧宿主的清凭据或轮换回调', async () => {
  const { manager, seed, engines, rows, removed } = fixture(false)
  const key = seed()
  await manager.restore(key)
  const old = engines[0]
  await manager.close()
  const current = await manager.restore(key)
  await assert.rejects(old.change(null), { code: 'closed' })
  await assert.rejects(old.change({ token: randomUUID() }), { code: 'closed' })
  assert.equal(rows.has(key), true)
  assert.deepEqual(removed, [])
  assert.equal(manager.current()?.client, current.client)
  await manager.close()
})

for (const nativeVault of [false, true]) {
  const host = nativeVault ? '原生' : '桌面'
  test(host + '：空闲管理器关闭和退出在返回 Promise 前就不再接受新操作', async () => {
    for (const operation of ['close', 'logout']) {
      const { manager, seed, engines } = fixture(nativeVault)
      const { client } = await manager.restore(seed())
      const closing = manager[operation]()
      const visible = !!manager.current()
      const late = assert.rejects(client.reconnect(), { code: 'closed', outcome: 'not_started' })
      await Promise.all([late, closing])
      assert.equal(visible, false)
      assert.ok(!engines[0].calls.includes('reconnect'))
    }
  })
  test(host + '：故障自动回收没有关闭回执，后续关闭和重开均不得报告成功', async () => {
    const { manager, seed, engines } = fixture(nativeVault)
    const key = seed()
    await manager.restore(key)
    const old = engines[0]
    old.release = Promise.withResolvers()
    old.emit(fatal)
    await old.closing.promise
    old.release.reject(Error('sdk_close_unconfirmed'))
    await assert.rejects(manager.close(), { code: 'sdk_close_unconfirmed' })
    await assert.rejects(manager.restore(key), { code: 'sdk_close_unconfirmed' })
    assert.equal(engines.length, 1)
  })
  test(host + '：普通断线与局部故障保留实例，终止故障立即停用，释放一次且不删除登录', async () => {
    for (const frame of [
      fatal,
      failed({ scope: 'engine' }),
      failed({ scope: 'history' }),
      failed({ scope: 'apps', marked: false }),
    ]) {
      const { manager, seed, engines, rows, forgotten, removed } = fixture(nativeVault)
      const key = seed(),
        { client } = await manager.restore(key)
      const old = engines[0]
      old.emit({ t: 'event', name: 'connection.changed', data: 'offline' })
      old.emit(failed({ scope: 'account' }))
      old.emit(failed({ scope: 'groups', marked: true }))
      assert.equal(manager.current()?.client, client)
      const stopped = []
      client.state.subscribe((state) => {
        if (state.lifecycle === 'failed') stopped.push(manager.current() === null)
      })
      const observed = []
      client.subscribe((event) => {
        if (event.name === 'sync.failed') observed.push(manager.current() === null)
      })
      old.emit(frame)
      assert.deepEqual(observed, [true])
      assert.deepEqual(stopped, [true])
      const late = client.reconnect()
      await assert.rejects(late, { code: 'closed' })
      assert.ok(!old.calls.includes('reconnect'))
      await manager.list()
      assert.equal(old.closed, 1)
      assert.equal(rows.has(key), true)
      assert.deepEqual([removed, forgotten], [[], []])
      const active = await manager.restore(key)
      old.emit(expired)
      await client.close()
      assert.equal(manager.current()?.client, active.client)
      assert.equal(old.closed, 1)
      await manager.close()
    }
  })
  test(host + '：直接关闭或退出托管实例立即收回权限，关闭回执前不交接，不重复执行副作用', async () => {
    for (const op of ['close', 'logout']) {
      const { manager, seed, engines, rows, forgotten } = fixture(nativeVault)
      const key = seed(),
        other = seed(),
        { client } = await manager.restore(key)
      const old = engines[0]
      old.release = Promise.withResolvers()
      const first = client[op](),
        again = client[op]()
      assert.equal(manager.current() === null, true)
      await old.closing.promise
      const handoff = manager.switchTo(other)
      await new Promise((r) => setImmediate(r))
      assert.ok(!engines.slice(1).some((e) => e.calls.includes('online')))
      old.release.resolve()
      await Promise.all([first, again, handoff])
      assert.equal(old.closed, 1)
      assert.equal(old.calls.filter((v) => v === 'logout').length, op === 'logout' ? 1 : 0)
      assert.equal(rows.has(key), op === 'close')
      assert.deepEqual(forgotten, nativeVault && op === 'logout' ? [key] : [])
      assert.equal(manager.current().account.key, other)
      await manager.close()
    }
  })
  test(host + '：交接验证时旧账号失效只清旧账号，清理队列不能关闭已接管的新账号', async () => {
    const { manager, store, seed, engines, rows, forgotten, removed } = fixture(nativeVault)
    const first = seed(),
      second = seed()
    await manager.restore(first)
    const old = engines[0]
    store.verify = (candidate, id, value) => {
      old.emit(expired)
      old.emit(expired)
      candidate.emit({ t: 'reply', id, value })
    }
    const active = await manager.switchTo(second)
    await manager.list()
    assert.equal(manager.current()?.client, active.client)
    assert.equal(old.closed, 1)
    assert.equal(engines[1].closed, 0)
    assert.deepEqual([...rows.keys()], [second])
    assert.deepEqual(removed, [first])
    assert.deepEqual(forgotten, nativeVault ? [first] : [])
    await manager.close()
  })
  test(host + '：候选实例验证期间引擎故障不能替换可用账号', async () => {
    const { manager, store, seed, engines } = fixture(nativeVault)
    const old = await manager.restore(seed())
    store.verify = (candidate, id, value) => {
      candidate.emit({ t: 'reply', id, value })
      candidate.emit(fatal)
    }
    await assert.rejects(manager.switchTo(seed()), { code: 'worker_failure' })
    assert.equal(manager.current()?.client, old.client)
    assert.equal(engines[0].closed, 0)
    assert.equal(engines[1].closed, 1)
    await manager.close()
  })
  test(host + '：关闭回执不明时禁止后续接管，不得把故障误当成登录失效', async () => {
    const { manager, seed, engines, rows, forgotten } = fixture(nativeVault)
    const key = seed(),
      other = seed()
    await manager.restore(key)
    const old = engines[0]
    old.release = Promise.withResolvers()
    const handoff = manager.switchTo(other)
    await old.closing.promise
    old.release.reject(Error('sdk_close_unconfirmed'))
    await assert.rejects(handoff, /sdk_close_unconfirmed/)
    assert.equal(manager.current(), null)
    assert.equal(engines[1].closed, 1)
    assert.ok(!engines[1].calls.includes('online'))
    await assert.rejects(manager.restore(key), { code: 'sdk_close_unconfirmed' })
    await assert.rejects(manager.restore(other), { code: 'sdk_close_unconfirmed' })
    assert.equal(engines.length, 2)
    assert.deepEqual(forgotten, [])
    assert.equal(rows.size, 2)
  })
  test(host + '：已开始的资料保存与失效删除串行执行，失效后不再覆盖已删除记录', async () => {
    const { manager, seed, engines, store, removed, rows } = fixture(nativeVault)
    const key = seed()
    await manager.restore(key)
    const save = store.save,
      started = Promise.withResolvers(),
      release = Promise.withResolvers()
    store.save = async (record) => {
      started.resolve()
      await release.promise
      await save(record)
    }
    const event = { t: 'event', name: 'account.changed', data: { ...rows.get(key).user, name: '迟到的资料' } }
    const active = engines[0]
    active.emit(event)
    await started.promise
    active.emit(event)
    active.emit(expired)
    assert.equal(manager.current(), null)
    release.resolve()
    assert.deepEqual(await manager.list(), [])
    assert.deepEqual(removed, [key])
    assert.equal(active.closed, 1)
  })
}
