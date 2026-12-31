import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { monitorSocket } from '../dist/hosts/common/heartbeat.js'
import { network } from '../dist/hosts/common/network.js'

test('桌面 Ping 和消息均能续期，静默 25 秒只通知一次；断开后迟到事件无效', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const socket = new EventEmitter()
  let expired = 0
  const guard = monitorSocket(socket, () => expired++)
  guard.received()
  t.mock.timers.tick(20000)
  socket.emit('ping')
  t.mock.timers.tick(20000)
  guard.received()
  t.mock.timers.tick(24999)
  assert.equal(expired, 0)
  t.mock.timers.tick(1)
  guard.stop()
  assert.equal(socket.listenerCount('ping'), 0)
  guard.received()
  t.mock.timers.tick(30000)
  assert.equal(expired, 1)
})

test('浏览器空闲才发探测，应答续期，超时不依赖浏览器关闭握手', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = []
  const socket = { readyState: 1, bufferedAmount: 0, send: (raw) => sent.push(JSON.parse(raw)) }
  let expired = 0
  const guard = monitorSocket(socket, () => expired++)
  guard.received()
  t.mock.timers.tick(9000)
  guard.received()
  t.mock.timers.tick(9000)
  assert.equal(sent.length, 0)
  t.mock.timers.tick(1000)
  assert.deepEqual(sent[0], { v: 2, kind: 'request', id: 'ping-1', method: 'system.ping' })
  guard.received()
  t.mock.timers.tick(10000)
  t.mock.timers.tick(14999)
  assert.equal(expired, 0)
  t.mock.timers.tick(1)
  assert.equal(expired, 1)
  guard.stop()
})

test('超时直接终止旧连接，不重复上报 close，不接收迟到消息，主动关闭撤销计时器', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = { serverUrl: 'https://example.test', serverId: 'test', userId: crypto.randomUUID() }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, data: { user: { id: target.userId } } }))
  const sockets = []
  const transport = network(target, { session: { token: 'test' } }, () => {
    const socket = Object.assign(new EventEmitter(), { readyState: 1, terminate: t.mock.fn() })
    sockets.push(socket)
    return socket
  })
  const changed = t.mock.fn(), receive = t.mock.fn()
  const open = async () => {
    const stop = transport.openSocket(receive, changed)
    await new Promise((resolve) => setImmediate(resolve))
    sockets.at(-1).onopen()
    return stop
  }
  const stop = await open()
  t.mock.timers.tick(25000)
  assert.equal(sockets[0].terminate.mock.callCount(), 1)
  assert.equal(changed.mock.callCount(), 1)
  const close = await open()
  sockets[0].onclose()
  sockets[0].onmessage({ data: 'late' })
  stop()
  close()
  t.mock.timers.tick(30000)
  await Promise.resolve()
  assert.equal(receive.mock.callCount(), 0)
  assert.equal(changed.mock.callCount(), 1)
  assert.equal(sockets[1].listenerCount('ping'), 0)
})
