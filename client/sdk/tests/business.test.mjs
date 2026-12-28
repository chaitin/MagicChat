import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'
import { createClient } from '../dist/typescript/index.js'

test('移动端私服推送、屏蔽和举报复用认证传输，不允许越界请求或离线重放', async (t) => {
  const { start, requests } = await fixture(t, ({ method, path, body }) => ({ method, path, body }))
  const client = await start()
  const id = uid(),
    grant_id = uid()
  const revoke = '/push/grants/' + id + '/revoke'
  for (const request of [
    {
      method: 'PUT',
      path: '/push/grants',
      body: {
        installation_id: id,
        grant_id,
        platform: 'ios',
        send_token: 'fixture',
        expires_at: new Date().toISOString(),
      },
    },
    { method: 'POST', path: revoke, body: { grant_id } },
    { method: 'POST', path: '/push/routes/resolve', body: { route_token: 'fixture' } },
    {
      method: 'POST',
      path: '/conversations/' + id + '/reports',
      body: { reason: 'spam', description: '测试' },
    },
    ...['GET', 'PUT', 'DELETE'].map((method) => ({ method, path: '/blocked-users/' + id })),
  ])
    assert.deepEqual(await client.request(request), request)
  const count = requests.length
  for (const request of [
    { method: 'POST', path: '/push/grants/../revoke' },
    { method: 'POST', path: '/push/grants/' + id + '%2Frevoke/revoke' },
    { method: 'PUT', path: '/push/presence' },
    { method: 'GET', path: '/push/grants' },
    { method: 'PUT', path: revoke },
    { method: 'DELETE', path: '/blocked-users/all' },
    { method: 'POST', path: '/me/deactivation/code', body: {} },
    { method: 'POST', path: '/me/deactivation', body: { code: '12345678', user_id: id } },
    { method: 'POST', path: '/me/deactivation', body: { code: '1234567x' } },
  ])
    await assert.rejects(client.request(request), { code: 'request_not_allowed' })
  await client.setOnline(false)
  await assert.rejects(client.request({ method: 'POST', path: revoke, body: { grant_id } }), {
    code: 'offline',
  })
  assert.deepEqual(await client.messages.pending(), [])
  assert.equal(requests.length, count)
})

test('注销验证码请求无正文；错误验证码不重试、不使登录失效，普通 401 仍失效', async (t) => {
  const path = '/me/deactivation'
  const { start, requests } = await fixture(t, (req) => {
    if (req.path === path + '/code') return { expires_in_seconds: 300, retry_after_seconds: 60 }
    if (req.path === path)
      return { statusCode: 401, code: req.body.code === '00000000' ? 'invalid_code' : 'unauthorized' }
    if (req.path === '/push/status') return { registered: true }
  })
  const client = await start()
  const expired = []
  client.subscribe((event) => {
    if (event.name === 'auth.expired') expired.push(event)
  })
  await client.request({ method: 'POST', path: path + '/code' })
  assert.equal(requests[0].body, undefined)
  await assert.rejects(client.request({ method: 'POST', path, body: { code: '00000000' } }), {
    code: 'invalid_code',
    execution: 'rejected',
    recovery: 'none',
  })
  assert.equal(requests.filter((r) => r.path === path).length, 1)
  assert.deepEqual(await client.request({ method: 'GET', path: '/push/status' }), { registered: true })
  assert.equal(expired.length, 0)
  await assert.rejects(client.request({ method: 'POST', path, body: { code: '12345678' } }), {
    code: 'unauthorized',
  })
  assert.equal(expired.length, 1)
})

test('恢复入口和登录一样拒绝非回环 HTTP，不能先把凭据交给传输', async () => {
  let opened = false
  await assert.rejects(
    createClient({
      serverId: '业务',
      userId: uid(),
      serverUrl: 'http://example.test',
      host: () => {
        opened = true
      },
    }),
  )
  assert.equal(opened, false)
})

test('内核拒绝所有旧项目、任务、文档和群关联操作，不发包也不入队', async (t) => {
  const { start, requests } = await fixture(t, () => ({}))
  const c = await start(),
    p = uid(),
    id = uid(),
    base = '/projects/' + p
  for (const path of [
    '/projects',
    base,
    base + '/groups',
    base + '/groups/' + id,
    base + '/members',
    base + '/tasks',
    base + '/tasks/' + id,
    base + '/tasks/' + id + '/activities',
    base + '/tasks/' + id + '/comments',
    base + '/documents',
    '/documents/' + id,
    '/documents/' + id + '/move',
    '/conversations/' + id + base,
    '/v2/sync/groups/' + id + '/projects',
  ]) {
    for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
      const body = ['POST', 'PATCH', 'PUT'].includes(method) ? {} : undefined
      await assert.rejects(
        c.request({ method, path, body }),
        { code: 'request_not_allowed' },
        method + ' ' + path,
      )
    }
  }
  await assert.rejects(
    c.request({ method: 'GET', path: base + '/tasks', query: { label: ['甲', '乙'], limit: 10 } }),
    { code: 'request_not_allowed' },
  )
  assert.equal(requests.length, 0)
  assert.deepEqual(await c.messages.pending(), [])
})

test('草稿和消息的异常参数只拒绝当前调用，不损坏已有数据或中断其他调用', async (t) => {
  const { start } = await fixture(t, () => ({})),
    c = await start(false),
    cid = uid()
  const cycle = {}
  cycle.self = cycle
  const valid = { text: '正常草稿' }
  await c.drafts.save(cid, valid)
  for (const payload of [1n, cycle, Infinity, NaN, new Map(), String.fromCharCode(0xd800)]) {
    await assert.rejects(c.messages.send({ conversationId: cid, body: { type: 'text', payload } }), {
      code: 'invalid_arguments',
    })
    await assert.rejects(c.drafts.save(cid, { payload }), { code: 'invalid_arguments' })
  }
  assert.deepEqual(await c.drafts.get(cid), valid)
  assert.deepEqual((await c.drafts.list())[cid], valid)
  const shared = { content: '重复引用不是循环引用' }
  await c.drafts.save(cid, { first: shared, second: shared })
  assert.deepEqual(await c.drafts.get(cid), { first: shared, second: shared })
  assert.deepEqual(await c.messages.pending(), [])
})

test('无效 JSON 不进入 Worker，也不会中断后续正常业务请求', async (t) => {
  const { start, requests } = await fixture(t, () => ({ ok: true }))
  const c = await start()
  const circular = {}
  circular.self = circular
  for (const body of [{ key: BigInt(1) }, { invalid: NaN }, circular, { v: new Map() }]) {
    await assert.rejects(c.request({ method: 'POST', path: '/push/routes/resolve', body }), {
      code: 'invalid_arguments',
    })
  }
  assert.deepEqual(await c.request({ method: 'GET', path: '/push/status' }), { ok: true })
  assert.equal(requests.length, 1)
})
test('绝对地址、路径穿越、未开放动作及伪造认证参数在发包前被拒绝', async (t) => {
  const { start, requests } = await fixture(t, () => ({}))
  const c = await start(),
    p = uid()
  for (const path of [
    'https://example.test/projects',
    '//example.test/projects',
    '/api/client/projects',
    '/projects?limit=10',
    '/projects#test',
    '/projects/../auth/logout',
    '/projects/%2e%2e/auth/logout',
    '/projects/' + p + '/tasks%2f..',
    '/projects/' + p + '/tasks/',
    '/projects/' + p + '/tasks/' + p + '/unknown',
    '/auth/native/refresh',
    '/auth/logout',
    '/me',
    '/v2/sync/state',
    '/conversations/' + p + '/messages',
    '/push/presence',
    '/apps/' + p + '/secret/regenerate',
  ]) {
    await assert.rejects(c.request({ method: 'GET', path }), { code: 'request_not_allowed' }, path)
  }
  for (const extra of [
    { headers: { Authorization: '替换' } },
    { serverUrl: 'https://example.test' },
    { method: 'DELETE' },
    { method: 'post' },
    { upload: {} },
    { body: { name: '不应发出' } },
    { query: { token: '不应发出' } },
    { query: { limit: 10 } },
    { query: { label: '旧筛选' } },
    { query: { cursor: ['a', 'b'] } },
    { query: { cursor: {} } },
  ]) {
    await assert.rejects(c.request({ method: 'GET', path: '/push/status', ...extra }), {
      code: 'request_not_allowed',
    })
  }
  assert.equal(requests.length, 0)
})
