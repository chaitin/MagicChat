import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid } from './fixture.mjs'
import { createClient } from '../dist/typescript/index.js'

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

test('业务请求只复用当前账号的 JSON 传输，保留任务筛选、分页与写入语义', async (t) => {
  const project = uid(),
    task = uid(),
    path = '/projects/' + project + '/tasks'
  const { start, requests } = await fixture(t, ({ path: p, method, params, body }) => {
    if (p === path)
      return {
        tasks: [{ id: task }],
        labels: params.getAll('label'),
        cursor: params.get('cursor'),
        keyword: params.get('keyword'),
        keys: [...params.keys()].sort(),
      }
    if (p === path + '/' + task) return { method, body }
    if (p === '/documents/' + task) return { statusCode: 403, code: 'access_denied' }
    if (p === '/projects') return { statusCode: 503, code: 'temporary' }
  })
  const c = await start()
  const keyword = '甲 &乙?x=1#@+%',
    cursor = 'a/b+c==',
    label = ['前端', 'A&B']
  assert.deepEqual(await c.request({ method: 'GET', path, query: { keyword, cursor, label, limit: 10 } }), {
    tasks: [{ id: task }],
    labels: label,
    cursor,
    keyword,
    keys: ['cursor', 'keyword', 'label', 'label', 'limit'],
  })
  const body = { title: '新标题', details: { tags: ['资料'], due: null } }
  assert.deepEqual(await c.request({ method: 'PATCH', path: path + '/' + task, body }), {
    method: 'PATCH',
    body,
  })
  await assert.rejects(c.request({ method: 'GET', path: '/documents/' + task }), { code: 'access_denied' })
  await assert.rejects(c.request({ method: 'POST', path: '/projects', body: { name: '不确定写入' } }), {
    code: 'network',
  })
  await c.setOnline(false)
  await assert.rejects(c.request({ method: 'GET', path: '/projects' }), { code: 'offline' })
  assert.equal(requests.filter((r) => r.path === '/projects').length, 1)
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
    await assert.rejects(c.request({ method: 'POST', path: '/projects', body }), {
      code: 'invalid_arguments',
    })
  }
  assert.deepEqual(await c.request({ method: 'GET', path: '/projects' }), { ok: true })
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
    { query: { cursor: ['a', 'b'] } },
    { query: { cursor: {} } },
  ]) {
    await assert.rejects(c.request({ method: 'GET', path: '/projects', ...extra }), {
      code: 'request_not_allowed',
    })
  }
  assert.equal(requests.length, 0)
})
