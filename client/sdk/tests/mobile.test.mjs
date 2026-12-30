import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { createClient } from '../dist/typescript/index.js'
import { mobileHost, nativeMobileHost } from '../dist/hosts/mobile.js'

test('原生 UTF-8 桥接等待 ready，按 ID 分发乱序响应并在 fatal 后拒绝新调用', async () => {
  const userId = crypto.randomUUID()
  let send,
    closed = false
  const requests = []
  const host = nativeMobileHost((target, emit) => {
    assert.equal(target.userId, userId)
    send = (frame) => emit(JSON.stringify(frame))
    send({ t: 'ready' })
    return {
      post: (raw) => requests.push(JSON.parse(raw)),
      close: () => {
        closed = true
      },
    }
  })
  const c = await createClient({
    serverId: 'native',
    serverUrl: 'https://mobile.example.test',
    userId,
    host,
  })
  const a = c.drafts.get(crypto.randomUUID()),
    b = c.drafts.get(crypto.randomUUID())
  send({ t: 'reply', id: requests[1].id, value: '乙' })
  send({ t: 'reply', id: requests[0].id, value: '甲' })
  assert.deepEqual(await Promise.all([a, b]), ['甲', '乙'])
  const inFlight = c.drafts.get(crypto.randomUUID())
  const events = []
  c.subscribe((event) => events.push(event))
  send({ t: 'fatal', error: 'native_failure' })
  await assert.rejects(inFlight, { code: 'native_failure' })
  await assert.rejects(c.drafts.get(crypto.randomUUID()), { code: 'closed' })
  assert.equal(closed, true)
  assert.deepEqual(events, [{ name: 'sync.failed', data: { scope: 'engine', code: 'worker_failure' } }])
})

test('宿主声明支持回执但未返回时，关闭明确失败而不是永久等待', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = nativeMobileHost((_, emit) => {
    emit(JSON.stringify({ t: 'ready', value: { closeAck: true } }))
    return { post() {}, close() {} }
  })
  const client = await createClient({
    userId: crypto.randomUUID(),
    serverId: 'test',
    serverUrl: 'https://example.test',
    host,
  })
  const closing = assert.rejects(client.close(), /sdk_close_unconfirmed/)
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(35001)
  await closing
})

test('原生引擎关闭回执前保持等待，停止派发迟到结果，重复关闭只触发一次', async () => {
  let emit,
    calls = 0,
    returned = false
  const requested = Promise.withResolvers()
  const host = nativeMobileHost((_, output) => {
    emit = (frame) => output(JSON.stringify(frame))
    emit({ t: 'ready', value: { closeAck: true } })
    return {
      post: () => {},
      close: () => {
        calls++
        requested.resolve()
      },
    }
  })
  const c = await createClient({
    userId: crypto.randomUUID(),
    serverId: 'native',
    serverUrl: 'https://mobile.example.test',
    host,
  })
  const events = []
  c.subscribe((e) => events.push(e))
  const closed = Promise.all([c.close(), c.close()]).then(() => {
    returned = true
  })
  await requested.promise
  emit({ t: 'event', name: 'notification.incoming', data: {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(returned, false)
  assert.equal(calls, 1)
  assert.deepEqual(events, [])
  emit({ t: 'closed' })
  await closed
  assert.equal(returned, true)
})
test('移动宿主接口：独立工作线程中的 WASM 访问 SQLite 和 HTTP、补查在线状态，拒绝不安全整数', { timeout: 15000 }, async (t) => {
  const host = mobileHost({
    async open(target, receive) {
      const worker = new Worker(new URL('mobile-worker.mjs', import.meta.url), {
        workerData: target,
      })
      worker.on('message', receive)
      return {
        post: (frame) => worker.postMessage(frame),
        close: async () => {
          await worker.terminate()
        },
      }
    },
  })
  const userId = crypto.randomUUID()
  const c = await createClient({
    serverId: 'sim',
    serverUrl: 'https://mobile.example.test',
    userId,
    host,
  })
  t.after(() => c.close())
  await c.start()
  const id = crypto.randomUUID()
  assert.equal((await c.contacts.getUser(id)).name, '测试成员')
  const peer = crypto.randomUUID(),
    initial = Promise.withResolvers()
  const stop = c.presence.watch('user', peer, (state) => {
    if (state.online !== null) initial.resolve(state.online)
  }, initial.reject)
  assert.equal(await initial.promise, false)
  stop()
  assert.deepEqual(await c.request({ method: 'GET', path: '/push/status' }), {
    owner: userId,
  })
  await c.setOnline(false)
  assert.equal(c.state.current().online, false)
  assert.equal(c.state.current().connection, 'offline')
  await assert.rejects(c.request({ method: 'PUT', path: '/push/preferences', body: {} }), {
    code: 'offline',
    execution: 'not_started',
    recovery: 'retry',
  })
  await c.drafts.save(id, { content: '移动端' })
  assert.equal((await c.drafts.get(id)).content, '移动端')
  await assert.rejects(c.conversations.markRead(id, Number.MAX_SAFE_INTEGER + 1), {
    code: 'unsafe_integer',
  })
})
