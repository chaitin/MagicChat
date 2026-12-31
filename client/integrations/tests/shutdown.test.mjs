import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { openChannel } from '../dist/typescript/common/channel.js'
import { integrationWorkerHost } from '../dist/hosts/integrations.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))
const target = { serverId: 's', serverUrl: 'https://chat.test', userId: 'u' }

test('close revokes the native meeting session once and rejects new operations immediately', async (t) => {
  const { client, calls } = await fixture(t)
  await client.meetings.configureNative({ deviceId: 'device', ringDeviceId: 'ring' })
  await client.meetings.request('/rtc/preferences')
  const first = client.close()
  const second = client.close()
  await assert.rejects(client.meetings.request('/rtc/preferences'), { code: 'closed' })
  await Promise.all([first, second])
  const logout = calls.filter((op) => op.url?.endsWith('/native/logout'))
  assert.equal(logout.length, 1)
  assert.equal(logout[0].headers.Authorization, 'Bearer meeting-only-token')
})

for (const heldStep of ['pkce', '/native/login', '/oidc/native-code']) {
  test('close stops the login chain while disconnect is pending at ' + heldStep, async (t) => {
    const entered = Promise.withResolvers()
    const operation = Promise.withResolvers()
    const disconnect = Promise.withResolvers()
    const { client, calls } = await fixture(t, async (op) => {
      if (op.action === heldStep || op.url?.endsWith(heldStep)) {
        entered.resolve()
        await operation.promise
      }
    })
    const unbind = client.meetings.attachMedia({ disconnect: () => disconnect.promise })
    t.after(() => {
      disconnect.resolve()
      operation.resolve()
      unbind()
    })
    await client.meetings.configureNative({ deviceId: 'device', ringDeviceId: 'ring' })
    const request = client.meetings.request('/rtc/preferences')
    const rejected = assert.rejects(request, { code: 'closed' })
    await entered.promise
    const closing = client.close()
    await rejected
    const cutoff = calls.length
    operation.resolve()
    await tick()
    await tick()
    assert.deepEqual(calls.slice(cutoff), [], 'old login must not resume during media disconnect')
    disconnect.resolve()
    await closing
  })
}

test('Host cancels ordinary transport synchronously and gates queued effects before disconnect', async () => {
  let receive
  let terminated = 0
  let ordinarySignal
  const requests = []
  const pending = Promise.withResolvers()
  const disconnect = Promise.withResolvers()
  const host = integrationWorkerHost(
    (callback) => {
      receive = callback
      queueMicrotask(() => callback({ t: 'ready' }))
      return {
        postMessage() {},
        terminate() {
          terminated++
        },
      }
    },
    async (op, signal, context) => {
      requests.push({ op, signal, context })
      if (!context?.cleanup) {
        ordinarySignal = signal
        return pending.promise
      }
      return null
    },
  )
  const channel = await host(target, () => {})
  channel.bindMeetingMedia({ disconnect: () => disconnect.promise })
  const frame = { t: 'io', op: 'integration', args: { action: 'external' } }
  receive({ ...frame, id: 1 })
  await tick()
  receive({ ...frame, id: 2 })
  channel.beginClose()
  assert.equal(ordinarySignal.aborted, true)
  receive({ ...frame, id: 3 })
  receive({ ...frame, id: 4, cleanup: true })
  await tick()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].context, { cleanup: true })
  assert.equal(requests[1].signal.aborted, false)
  const closing = channel.close()
  assert.equal(requests[1].signal.aborted, true)
  receive({ ...frame, id: 5, cleanup: true })
  pending.resolve(null)
  await tick()
  assert.equal(requests.length, 2)
  disconnect.resolve()
  await closing
  assert.equal(terminated, 1)
})

test('a broken final command still releases the carrier without reopening the public channel', async () => {
  let closed = 0
  let begin = 0
  const channel = await openChannel(
    async (_target, receive) => ({
      beginClose() {
        begin++
      },
      post(frame) {
        receive({ t: 'reply', id: frame.id, error: 'cleanup_failed' })
      },
      close() {
        closed++
      },
    }),
    target,
  )
  const closing = channel.shutdown(false, 'integrations.close')
  assert.equal(begin, 1)
  await assert.rejects(channel.call('integrations.modules'), { code: 'closed' })
  await assert.rejects(closing, { code: 'cleanup_failed' })
  assert.equal(closed, 1)
  await assert.rejects(channel.shutdown(false, 'integrations.close'), { code: 'cleanup_failed' })
  assert.equal(closed, 1)
})

test('an unresponsive final command times out and releases its carrier', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = 0
  const channel = await openChannel(
    async () => ({
      post() {},
      close() {
        closed++
      },
    }),
    target,
  )
  const closing = channel.shutdown(false, 'integrations.close')
  const rejected = assert.rejects(closing, { code: 'timeout' })
  await Promise.resolve()
  t.mock.timers.tick(5000)
  await rejected
  assert.equal(closed, 1)
})

test('Host terminates the worker even if media teardown never settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let terminated = 0
  const host = integrationWorkerHost(
    (receive) => {
      queueMicrotask(() => receive({ t: 'ready' }))
      return {
        postMessage() {},
        terminate() {
          terminated++
        },
      }
    },
    async () => null,
  )
  const channel = await host(target, () => {})
  channel.bindMeetingMedia({ disconnect: () => new Promise(() => {}) })
  const closing = channel.close()
  const rejected = assert.rejects(closing, { code: 'timeout' })
  assert.equal(terminated, 1)
  t.mock.timers.tick(5000)
  await rejected
})

test('cleanup retains capacity when every public command slot is occupied', async (t) => {
  const held = Promise.withResolvers()
  const { client } = await fixture(t, (op) =>
    op.path === '/documents/workspace' ? held.promise : undefined,
  )
  const waiting = Array.from({ length: 2048 }, () =>
    client.documents.workspace().then(
      () => 'delivered',
      (error) => error.code,
    ),
  )
  await client.close()
  assert.ok((await Promise.all(waiting)).every((code) => code === 'closed'))
  held.resolve({})
})
