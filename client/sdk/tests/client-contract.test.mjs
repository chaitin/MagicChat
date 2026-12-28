import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '../dist/typescript/index.js'
import { fixture, uid, group, message, waitFor } from './fixture.mjs'

function localHost() {
  let receive
  const commands = []
  const host = async (_, emit) => {
    receive = emit
    return {
      post(frame) {
        commands.push(frame)
      },
      close() {},
    }
  }
  return {
    open: () => createClient({ host, serverId: 'test', serverUrl: 'https://example.test', userId: uid() }),
    commands,
    emit(frame) {
      receive(frame)
    },
    event(name, data) {
      receive({ t: 'event', name, data })
    },
    reply(value, error, execution) {
      receive({ t: 'reply', id: commands.at(-1).id, value, error, execution })
    },
  }
}

test('执行证据区分派发前拦截、内核未执行、明确拒绝和写入回执丢失；同一错误码不代表同一结果', async (t) => {
  const { start, requests } = await fixture(t, ({ path }) => {
    if (path === '/push/preferences') return { statusCode: 403, code: 'forbidden' }
    if (path === '/push/routes/resolve') return { statusCode: 503, code: 'network' }
    if (path.endsWith('/messages/forward')) return { statusCode: 503, code: 'network' }
    if (path === '/push/status') return { statusCode: 503, code: 'network' }
    if (path === '/conversations/groups') return { conversation: { id: 'bad' } }
  })
  const c = await start(false)
  const write = { method: 'PUT', path: '/push/preferences', body: { pause_when_desktop_active: true } }
  await assert.rejects(c.request(write, { signal: AbortSignal.abort() }), {
    code: 'cancelled',
    outcome: 'not_started',
    execution: 'not_started',
    recovery: 'none',
  })
  await assert.rejects(c.request(write), {
    code: 'offline',
    outcome: 'unknown',
    execution: 'not_started',
    recovery: 'retry',
  })
  await assert.rejects(c.request({ method: 'POST', path: '/auth/logout' }), {
    code: 'request_not_allowed',
    execution: 'not_started',
    recovery: 'none',
  })
  assert.equal(requests.length, 0)
  await c.setOnline(true)
  await assert.rejects(c.request(write), { code: 'forbidden', execution: 'rejected', recovery: 'none' })
  await assert.rejects(c.request({ method: 'GET', path: '/push/status' }), {
    code: 'network',
    execution: 'unknown',
    recovery: 'retry',
  })
  await assert.rejects(c.request({ method: 'POST', path: '/push/routes/resolve', body: {} }), {
    code: 'network',
    execution: 'unknown',
    recovery: 'reconcile',
  })
  await assert.rejects(
    c.messages.forward({
      clientForwardId: uid(),
      sourceConversationId: uid(),
      messageIds: [uid()],
      targetConversationIds: [uid()],
    }),
    { execution: 'unknown', recovery: 'retry_with_same_key' },
  )
  await assert.rejects(c.conversations.create({ type: 'group', name: '新群', memberIds: [uid()] }), {
    execution: 'unknown',
    recovery: 'reconcile',
  })
  assert.equal(requests.filter((r) => r.path === '/conversations/groups').length, 1)
  assert.deepEqual(await c.messages.pending(), [])
})

test('并发请求的执行证据互不污染，未知写入不会自动重放', async (t) => {
  const reached = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { start, requests } = await fixture(t, async ({ path }) => {
    if (path === '/push/preferences') {
      reached.resolve()
      await release.promise
      return { statusCode: 403, code: 'forbidden' }
    }
    if (path === '/push/routes/resolve') return { statusCode: 503, code: 'temporary' }
  })
  const c = await start()
  const first = c.request({ method: 'PUT', path: '/push/preferences', body: {} })
  await reached.promise
  await assert.rejects(c.request({ method: 'POST', path: '/push/routes/resolve', body: {} }), {
    execution: 'unknown',
    recovery: 'reconcile',
  })
  await assert.rejects(c.request({ method: 'GET', path: '/not-allowed' }), { execution: 'not_started' })
  release.resolve()
  await assert.rejects(first, { execution: 'rejected', recovery: 'none' })
  assert.equal(requests.filter((r) => r.path.startsWith('/push/')).length, 2)
})

test('自定义旧宿主没有执行证据时保守核对，不因错误码或无法识别的新值而重发', async () => {
  const h = localHost(),
    c = await h.open()
  try {
    for (const value of [undefined, 'not-a-stage']) {
      const job = c.request({ method: 'POST', path: '/push/routes/resolve', body: {} })
      h.reply(undefined, 'offline', value)
      await assert.rejects(job, { outcome: 'unknown', execution: 'unknown', recovery: 'reconcile' })
    }
    const start = c.start()
    h.reply({})
    await start
    h.event('auth.expired', null)
    await assert.rejects(c.messages.pending(), {
      code: 'unauthorized',
      execution: 'not_started',
      recovery: 'reauthenticate',
    })
  } finally {
    await c.close()
  }
})
