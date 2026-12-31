import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createAuth, login } from '../dist/hosts/desktop.js'
import { network } from '../dist/hosts/common/network.js'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import * as desktop from '../dist/hosts/desktop.js'
test('Cookie 注销成功后不再请求本人资料，失败时仍复核身份', async (t) => {
  const userId = crypto.randomUUID(),
    calls = []
  const auth = network({ serverId: 'web', serverUrl: 'https://mobile.example.test', userId }, {}, () => {})
  let success = false
  t.mock.method(globalThis, 'fetch', async (url) => {
    const me = url.endsWith('/me')
    calls.push(me ? '本人' : '注销')
    if (me) return Response.json({ success: true, data: { user: { id: userId } } })
    return success
      ? Response.json({ success: true, data: {} })
      : Response.json({ success: false, error: { code: 'conflict' } }, { status: 409 })
  })
  const request = () =>
    auth.request(
      { method: 'POST', path: '/me/deactivation', body: { code: '01234567' } },
      new AbortController().signal,
    )
  assert.equal(JSON.parse(await request()).success, false)
  success = true
  assert.deepEqual(JSON.parse(await request()), { success: true, data: {} })
  assert.deepEqual(calls, ['本人', '注销', '本人', '本人', '注销'])
  await assert.rejects(request(), { message: 'unauthorized' })
})
test('刷新在途关闭账号会等待落盘，重开使用新凭据且注销撤销最新一对令牌', async (t) => {
  const opts = settings(t),
    started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const soon = credential('old', 30),
    fresh = credential('fresh')
  const { target, user, requests } = await fixture(t, async ({ path }, { user }) => {
    if (path === '/auth/login') return { user, mobile_session: soon }
    if (path === '/auth/native/refresh') {
      started.resolve()
      await release.promise
      return fresh
    }
  })
  const manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const signed = await manager.login({ ...target, email: user.email, password: 'test' })
  await started.promise
  const closing = manager.close()
  release.resolve()
  await closing
  assert.equal(manager.current(), null)
  const restored = await manager.restore(signed.account.key)
  assert.equal(restored.account.user.id, user.id)
  await manager.logout()
  assert.equal(requests.filter((r) => r.path.endsWith('/refresh')).length, 1)
  assert.equal(requests.find((r) => r.path.endsWith('/revoke')).body.refresh_token, fresh.refresh_token)
  assert.equal((await manager.list()).length, 0)
})

test('登录失败不影响当前账号；保存记录与账号键不符时离线恢复拒绝串号', async (t) => {
  const opts = settings(t)
  const { target, user } = await fixture(t, ({ path, body }) =>
    path === '/auth/login' && body.password === '错' ? { statusCode: 401 } : undefined,
  )
  const manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const signed = await manager.login({ ...target, email: user.email, password: '测试' })
  await assert.rejects(manager.login({ ...target, email: user.email, password: '错' }), {
    code: 'unauthorized',
  })
  assert.equal(manager.current().account.key, signed.account.key)
  await manager.close()
  const key = '0'.repeat(64),
    folder = join(opts.directory, 'sessions')
  const { copyFileSync } = await import('node:fs')
  copyFileSync(join(folder, signed.account.key + '.session'), join(folder, key + '.session'))
  await assert.rejects(manager.restore(key, { online: false }), { code: 'account_mismatch' })
  await assert.rejects(manager.remove('../'), { code: 'invalid_account' })
})

test('授权窗口未响应也能取消，不发送临时凭据交换请求', async (t) => {
  const { target, requests } = await fixture(t)
  const auth = createAuth(target),
    controller = new AbortController()
  await assert.rejects(
    auth.loginWithThirdParty(
      'work',
      async () => {
        controller.abort()
        return new Promise(() => {})
      },
      controller.signal,
    ),
    { code: 'cancelled' },
  )
  assert.equal(requests.length, 1)
})
test('修改本人资料后会话、联系人及加密账号摘要同步，非法头像与昵称策略不会污染缓存', async (t) => {
  const opts = settings(t)
  const { target, user, requests } = await fixture(t, ({ path, method, body }, { user }) => {
    if (path === '/me' && method === 'PATCH') {
      if (body.nickname === '禁止') return { statusCode: 403, code: 'nickname_editing_disabled' }
      return { user: { ...user, ...body } }
    }
  })
  const manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const { client: c, account } = await manager.login({ ...target, email: user.email, password: '测试' })
  const changed = Promise.withResolvers()
  const off = c.subscribe((e) => {
    if (e.name === 'account.changed') changed.resolve(e.data)
  })
  const avatar = '/assets/avatars/builtin/64.webp'
  const updated = await c.account.updateProfile({ nickname: '  新称呼 ', avatar })
  assert.equal(updated.nickname, '新称呼')
  assert.equal((await changed.promise).avatar, avatar)
  off()
  assert.equal((await c.contacts.getUser(user.id)).nickname, '新称呼')
  assert.equal(manager.current().account.user.avatar, avatar)
  assert.equal((await manager.list())[0].user.nickname, '新称呼')
  await assert.rejects(c.account.updateProfile({ avatar: 'file:///invalid' }), { code: 'invalid_avatar' })
  await assert.rejects(c.account.updateProfile({ nickname: '禁止' }), { code: 'nickname_editing_disabled' })
  assert.equal(requests.filter((x) => x.method === 'PATCH').length, 2)
  await manager.close()
  const after = await manager.restore(account.key, { online: false })
  assert.equal(after.account.user.nickname, '新称呼')
  assert.equal((await after.client.contacts.getUser(user.id)).avatar, avatar)
  await assert.rejects(after.client.account.updateProfile({ nickname: '失败' }), { code: 'offline' })
})
test('本人资料身份不符时，桌面管理器先收回实例再通知；重新登录仍能读取原草稿', async (t) => {
  const { target, user, requests } = await fixture(t, ({ method, path }, { user }) => {
    if (method === 'PATCH' && path === '/me') return { user: { ...user, id: uid() } }
  })
  const manager = desktop.createAccountManager(settings(t))
  t.after(() => manager.close())
  const login = () => manager.login({ ...target, email: user.email, password: '测试' })
  const first = await login(),
    cid = uid()
  await first.client.drafts.save(cid, { text: '保留原草稿' })
  const observed = []
  first.client.subscribe((event) => {
    if (event.name === 'auth.expired') observed.push(manager.current() === null)
  })
  await assert.rejects(first.client.account.updateProfile({ nickname: '核对' }), { code: 'account_mismatch' })
  assert.deepEqual(observed, [true])
  assert.equal(manager.current(), null)
  assert.deepEqual(await manager.list(), [])
  await assert.rejects(manager.switchTo(first.account.key), { code: 'account_not_found' })
  await assert.rejects(first.client.account.getMe(), { code: 'unauthorized' })
  const next = await login()
  assert.notEqual(next.client, first.client)
  assert.deepEqual(await next.client.drafts.get(cid), { text: '保留原草稿' })
  assert.equal(requests.filter((row) => row.path === '/auth/native/revoke').length, 0)
})

test('主动注销期间已在途的后台状态请求不应被误判为登录失效', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    revoking = Promise.withResolvers(),
    finish = Promise.withResolvers()
  const { target, user, session } = await fixture(t, async ({ path }) => {
    if (path === '/v2/sync/state') {
      started.resolve()
      await release.promise
      return { conversations: [], has_more: false }
    }
    if (path === '/auth/native/revoke') {
      revoking.resolve()
      await finish.promise
      return {}
    }
  })
  const opts = settings(t)
  const { createClient } = await import('../dist/typescript/index.js')
  const client = await createClient({
    ...target,
    userId: user.id,
    host: desktop.desktopHost({ directory: opts.directory, session }),
  })
  t.after(() => client.close())
  let expired = false
  client.subscribe((e) => {
    if (e.name === 'auth.expired') expired = true
  })
  await client.start()
  const sync = client.sync().catch((e) => e.code)
  await started.promise
  const logout = client.logout().then(
    () => null,
    (e) => e.code,
  )
  await revoking.promise
  release.resolve()
  const code = await sync
  finish.resolve()
  const result = await logout
  assert.deepEqual({ result, expired, code }, { result: null, expired: false, code: 'closed' })
})
function settings(t) {
  const directory = mkdtempSync(join(tmpdir(), 'accounts-')),
    key = randomBytes(32)
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), bytes])
    },
    decryptString(bytes) {
      const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      d.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString()
    },
  }
  return { directory, safeStorage }
}

test('只读候选在联网前拒绝待发，普通模式离线重开仍保留同一任务', async t=>{
  const opts=settings(t)
  const {target,requests}=await fixture(t)
  const manager=desktop.createAccountManager(opts)
  t.after(()=>manager.close())
  const {account,client}=await manager.login({...target,email:'test@example.test',password:'test'})
  await client.setOnline(false)
  const row=await client.messages.send({conversationId:uid(),body:{type:'text',content:'不能发送'}})
  await manager.close()
  const guarded=desktop.createAccountManager({...opts,requireEmptyQueue:true})
  t.after(()=>guarded.close())
  const before=requests.length
  await assert.rejects(guarded.restore(account.key),{code:'pending_local_work'})
  assert.equal(guarded.current(),null)
  assert.equal(requests.length,before)
  const restored=await manager.restore(account.key,{online:false})
  assert.deepEqual((await restored.client.messages.pending()).map(m=>m.clientMessageId),[row.clientMessageId])
})

test('只读候选检查隐藏会话里的离线已读，拒绝上线且不清空水位', async t=>{
  const opts=settings(t),id=uid()
  const chat={ id, type:'group',hidden:true,history_visible_from_seq:1,last_message_seq:9,last_read_seq:2,last_event_seq:0 }
  const {target,requests}=await fixture(t,({path})=>path==='/v2/sync/state'?{conversations:[chat]}:undefined)
  const manager=desktop.createAccountManager(opts)
  t.after(()=>manager.close())
  const {account,client}=await manager.login({...target,email:'test@example.test',password:'test'})
  await client.conversations.list({includeHidden:true})
  await client.setOnline(false)
  await client.conversations.markRead(id,8)
  await manager.close()
  const guarded=desktop.createAccountManager({...opts,requireEmptyQueue:true})
  t.after(()=>guarded.close())
  const before=requests.length
  await assert.rejects(guarded.restore(account.key),{code:'pending_local_work'})
  assert.equal(requests.length,before)
  const restored=await manager.restore(account.key,{online:false})
  assert.equal((await restored.client.conversations.get(id)).readPending,true)
})

test('多服务器同一用户独立恢复，切换关闭旧实例，离线注销只移除当前凭据', async (t) => {
  const opts = settings(t)
  const common = { id: uid(), name: '同一用户', email: 'shared@example.test' }
  const endpoint = async () =>
    fixture(t, ({ path }, { session }) =>
      path === '/auth/login'
        ? { user: common, mobile_session: session }
        : path === '/me'
          ? { user: common }
          : undefined,
    )
  const a = await endpoint(),
    b = await endpoint()
  const manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const one = await manager.login({ ...a.target, email: common.email, password: '密码A' })
  const cid = uid()
  await one.client.drafts.save(cid, { content: '账号 A' })
  const two = await manager.login({ ...b.target, email: common.email, password: '密码B' })
  assert.notEqual(one.account.key, two.account.key)
  assert.equal(await two.client.drafts.get(cid), null)
  await assert.rejects(one.client.drafts.get(cid), { code: 'closed' })
  await two.client.drafts.save(cid, { content: '账号 B' })
  const all = await manager.list()
  assert.equal(all.length, 2)
  assert.equal(JSON.stringify(all).includes('token'), false)
  assert.equal(all[0].key, two.account.key)
  for (const file of readdirSync(join(opts.directory, 'sessions'))) {
    const data = readFileSync(join(opts.directory, 'sessions', file))
    assert.ok(!data.includes('access-one') && !data.includes('renew-one') && !data.includes('密码'))
  }
  await manager.close()
  const restored = desktop.createAccountManager(opts)
  t.after(() => restored.close())
  const count = a.requests.length + b.requests.length
  const last = await restored.restore(undefined, { online: false })
  assert.equal((await last.client.drafts.get(cid)).content, '账号 B')
  const previous = await restored.switchTo(one.account.key, { online: false })
  assert.equal((await previous.client.drafts.get(cid)).content, '账号 A')
  assert.equal(count, a.requests.length + b.requests.length)
  await assert.rejects(restored.logout(), { code: 'offline' })
  assert.deepEqual(
    (await restored.list()).map((v) => v.key),
    [two.account.key],
  )
  await restored.remove(two.account.key)
  assert.equal((await restored.list()).length, 0)
})

test('安全存储不可用时拒绝登录；已保存会话失效后清理索引', async (t) => {
  const opts = settings(t)
  const { user, target, requests } = await fixture(t, ({ path }) =>
    path === '/v2/sync/state' || path === '/auth/native/refresh' ? { statusCode: 401 } : undefined,
  )
  const manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const input = { ...target, email: user.email, password: 'secret' }
  opts.safeStorage.isEncryptionAvailable = () => false
  await assert.rejects(manager.login(input), { code: 'secure_storage_unavailable' })
  assert.equal(requests.length, 0)
  opts.safeStorage.isEncryptionAvailable = () => true
  const opened = await manager.login(input)
  await assert.rejects(opened.client.sync(), { code: 'unauthorized' })
  assert.equal((await manager.list()).length, 0)
})

test('临期凭据单次轮换，核对身份、等待安全保存后才能执行业务，注销使用新刷新凭据', async (t) => {
  const fresh = credential('two'),
    written = Promise.withResolvers(),
    release = Promise.withResolvers()
  const { target, user, requests } = await fixture(t, ({ path }) =>
    path === '/auth/native/refresh' ? fresh : undefined,
  )
  const auth = network(
    { ...target, userId: user.id },
    {
      session: credential('one', 10),
      onSession: async (value) => {
        if (value) {
          written.resolve(value)
          await release.promise
        }
      },
    },
    () => assert.fail(),
  )
  const signal = new AbortController().signal
  const batch = Array.from({ length: 8 }, () =>
    auth.request({ method: 'GET', path: '/v2/sync/state' }, signal),
  )
  const result = await Promise.race([written.promise, Promise.all(batch).then(() => null)])
  assert.equal(result?.token, fresh.token)
  assert.equal(requests.filter((r) => r.path === '/v2/sync/state').length, 0)
  release.resolve()
  await Promise.all(batch)
  assert.equal(requests.filter((r) => r.path.endsWith('/refresh')).length, 1)
  assert.ok(
    requests
      .filter((r) => r.path === '/v2/sync/state')
      .every((r) => r.headers.authorization === 'Bearer ' + fresh.token),
  )
  await auth.request({ method: 'POST', path: '/auth/logout' }, signal)
  assert.equal(requests.at(-1).path, '/auth/native/revoke')
  assert.equal(requests.at(-1).body.refresh_token, fresh.refresh_token)
})
test('并发 401 合并刷新，刷新后的身份不符时不使用新身份进行业务写入', async (t) => {
  const fresh = credential('two'),
    calls = []
  const { target, user, requests } = await fixture(t, ({ path, headers }) => {
    if (path === '/auth/native/refresh') return fresh
    if (path === '/me' && headers.authorization === 'Bearer ' + fresh.token) return { user: { id: uid() } }
    if (path === '/business' && headers.authorization === 'Bearer access-one') return { statusCode: 401 }
  })
  const auth = network(
    { ...target, userId: user.id },
    { session: credential(), onSession: (v) => calls.push(v) },
    () => assert.fail(),
  )
  const response = await Promise.allSettled(
    Array.from({ length: 6 }, () =>
      auth.request({ method: 'POST', path: '/business' }, new AbortController().signal),
    ),
  )
  assert.ok(
    response.every(
      (r) => r.status === 'rejected' && ['account_mismatch', 'unauthorized'].includes(r.reason.message),
    ),
  )
  assert.equal(requests.filter((r) => r.path.endsWith('/refresh')).length, 1)
  assert.ok(
    !requests.some((r) => r.path === '/business' && r.headers.authorization === 'Bearer ' + fresh.token),
  )
  assert.deepEqual(calls, [null])
})

test('桌面宿主、推送偏好和 IM 同时遇到 401 只轮换一次，取消等待者不撤销其他请求', async (t) => {
  const gate = Promise.withResolvers(),
    refreshStarted = Promise.withResolvers(),
    release = Promise.withResolvers()
  const fresh = credential('new'),
    old = credential()
  let arrived = 0
  const { target, user, requests } = await fixture(t, async ({ path, headers }) => {
    if (path === '/auth/native/refresh') {
      refreshStarted.resolve()
      await release.promise
      return fresh
    }
    if (['/v2/sync/state', '/example', '/push/preferences'].includes(path)) {
      if (headers.authorization === 'Bearer ' + old.token) {
        if (++arrived === 3) gate.resolve()
        await gate.promise
        return { statusCode: 401 }
      }
      if (path === '/example') return { name: '联合验证' }
      if (path === '/push/preferences') return { pause_when_desktop_active: true }
    }
  })
  const manager = desktop.createAccountManager({
    ...settings(t),
    applicationRoute: () => ({ method: 'GET', path: '/example' }),
  })
  t.after(() => manager.close())
  const { client } = await manager.login({ ...target, email: user.email, password: '测试' })
  const controller = new AbortController()
  const application = manager.requestApplicationJSON(client, 'load')
  const cancelled = client
    .request({ method: 'GET', path: '/push/preferences' }, { signal: controller.signal })
    .catch((e) => e.code)
  const sync = client.sync()
  await refreshStarted.promise
  controller.abort()
  release.resolve()
  assert.equal(await cancelled, 'cancelled')
  assert.deepEqual(JSON.parse(await application).data, { name: '联合验证' })
  assert.deepEqual((await sync).failed, [])
  const business = requests.filter((r) => r.path === '/example')
  assert.deepEqual(
    business.map((r) => r.headers.authorization),
    ['Bearer ' + old.token, 'Bearer ' + fresh.token],
  )
  assert.equal(requests.filter((r) => r.path.endsWith('/refresh')).length, 1)
  await manager.logout()
  assert.equal(requests.at(-1).body.refresh_token, fresh.refresh_token)
})
test('桌面通道默认关闭，只读管理器即便配置路由也无法开启', async (t) => {
  const { target, user, requests } = await fixture(t)
  for (const options of [
    {},
    { requireEmptyQueue: true, applicationRoute: () => ({ method: 'GET', path: '/example' }) },
  ]) {
    const manager = desktop.createAccountManager({ ...settings(t), ...options })
    try {
      const { client } = await manager.login({ ...target, email: user.email, password: '测试' })
      assert.equal(client.requestApplicationJSON, undefined)
      await assert.rejects(manager.requestApplicationJSON(client, 'load'), {
        code: 'request_not_allowed',
        outcome: 'not_started',
      })
    } finally {
      await manager.close()
    }
  }
  assert.equal(
    requests.some((r) => r.path === '/example'),
    false,
  )
})

test('桌面宿主只发固定同源 JSON，拦截认证、消息、绝对地址和自定义头，失败写入不重放', async (t) => {
  const { target, user, requests } = await fixture(t, ({ path }) => {
    if (path === '/example') return { statusCode: 503 }
  })
  // 故意模拟错误的宿主映射，验证 Worker 的第二层限制。
  const manager = desktop.createAccountManager({ ...settings(t), applicationRoute: (v) => v })
  t.after(() => manager.close())
  const { client } = await manager.login({ ...target, email: user.email, password: '测试' })
  const send = (input) => manager.requestApplicationJSON(client, input)
  const path = '/example'
  const invalid = [
    ...[
      '/auth/logout',
      '/auth/native/refresh',
      '/me/deactivation',
      '/me',
      '/apps',
      '/push/grants',
      '/conversations/' + uid() + '/messages',
      '/v2/sync/messages',
      'https://example.test/x',
      '//example.test',
      '/a/../auth/logout',
      '/a/%2e%2e',
      '/a?x',
      '/a#x',
      '/a//b',
    ].map((path) => ({ method: 'POST', path })),
    { method: 'POST', path, headers: {} },
    { method: 'POST', path, upload: {} },
    { method: 'GET', path, body: {} },
    { method: 'POST', path, query: [['key', 'value']] },
    { method: 'GET', path, query: [['key', {}]] },
    { method: 'HEAD', path },
  ]
  for (const input of invalid) await assert.rejects(send(input), { code: 'request_not_allowed' })
  for (const v of [1n, new Map(), NaN, String.fromCharCode(0xd800)])
    await assert.rejects(send({ method: 'POST', path, body: { v } }), {
      code: 'invalid_arguments',
      outcome: 'not_started',
    })
  assert.equal(
    requests.some((r) => r.method === 'POST' && r.path !== '/auth/login'),
    false,
  )
  await assert.rejects(send({ method: 'POST', path, body: { key: '一次提交' } }), {
    code: 'network',
    outcome: 'unknown',
    retryable: false,
  })
  await client.setOnline(false)
  await assert.rejects(send({ method: 'POST', path, body: {} }), { code: 'offline', outcome: 'not_started' })
  await client.setOnline(true)
  assert.deepEqual(await client.messages.pending(), [])
  assert.equal(requests.filter((r) => r.path === path).length, 1)
})

test('桌面请求绑定具体引擎和联网周期，取消、切换、同账号重开不交付旧值；认证失效只通知一次', async (t) => {
  const waits = Array.from({ length: 3 }, () => ({
    arrived: Promise.withResolvers(),
    release: Promise.withResolvers(),
  }))
  let calls = 0,
    expired = false
  const a = await fixture(t, async ({ path }) => {
    if (path === '/auth/native/refresh') return { statusCode: 401 }
    if (path !== '/example') return
    if (expired) return { statusCode: 401 }
    const item = waits[calls++]
    if (item) {
      item.arrived.resolve()
      await item.release.promise
    }
    return { name: '甲' }
  })
  const b = await fixture(t, ({ path }) => (path === '/example' ? { name: '乙' } : undefined))
  const manager = desktop.createAccountManager({
    ...settings(t),
    applicationRoute: () => ({ method: 'GET', path: '/example' }),
  })
  t.after(() => manager.close())
  const login = ({ target, user }) => manager.login({ ...target, email: user.email, password: '测试' })
  const first = await login(a)
  const read = (active, signal) => manager.requestApplicationJSON(active.client, 'read', signal)
  const cancel = new AbortController()
  await assert.rejects(read(first, AbortSignal.abort()), { code: 'cancelled', outcome: 'not_started' })
  let next
  for (const [i, code] of ['cancelled', 'offline', 'closed'].entries()) {
    const result = assert.rejects(read(first, i === 0 ? cancel.signal : undefined), { code })
    await waits[i].arrived.promise
    if (i === 0) cancel.abort()
    if (i === 1) await first.client.setOnline(false)
    if (i === 2) next = await login(b)
    await result
    waits[i].release.resolve()
    if (i === 1) await first.client.setOnline(true)
  }
  assert.equal(JSON.parse(await read(next)).data.name, '乙')
  const reopened = await manager.switchTo(first.account.key)
  assert.notEqual(reopened.client, first.client)
  for (const old of [first, next]) await assert.rejects(read(old), { code: 'closed', outcome: 'not_started' })
  assert.equal(JSON.parse(await read(reopened)).data.name, '甲')
  const notified = Promise.withResolvers()
  let events = 0
  reopened.client.subscribe((event) => {
    if (event.name === 'auth.expired') {
      events++
      notified.resolve()
    }
  })
  expired = true
  await assert.rejects(read(reopened), (e) => ['unauthorized', 'closed'].includes(e.code))
  await notified.promise
  assert.equal(manager.current(), null)
  await assert.rejects(read(reopened), { code: 'closed', outcome: 'not_started' })
  assert.equal(events, 1)
  assert.deepEqual(
    (await manager.list()).map((v) => v.key),
    [next.account.key],
  )
})

test('关闭和退出立即停止接受请求，释放前台时不回传旧结果，重复退出只撤销一次', async (t) => {
  for (const operation of ['close', 'logout']) {
    const entered = Promise.withResolvers(),
      drain = Promise.withResolvers(),
      seen = Promise.withResolvers(),
      release = Promise.withResolvers()
    const { target, user, requests } = await fixture(t, async ({ path }) => {
      if (path === '/push/presence') {
        entered.resolve()
        await drain.promise
        return { foreground: false }
      }
      if (path === '/push/preferences') {
        seen.resolve()
        await release.promise
        return { name: '旧账号' }
      }
    })
    const manager = desktop.createAccountManager(settings(t))
    t.after(() => manager.close())
    const { client: c } = await manager.login({ ...target, email: user.email, password: '测试' })
    const result = c.request({ method: 'GET', path: '/push/preferences' }).then(
      (v) => v,
      (e) => e.code,
    )
    await seen.promise
    await c.device.setForeground(false)
    await entered.promise
    const closing = c[operation](),
      again = c[operation]()
    const late = c
      .request({ method: 'PUT', path: '/push/preferences', body: { pause_when_desktop_active: true } })
      .then(
        (v) => v,
        (e) => e.code,
      )
    release.resolve()
    drain.resolve()
    await Promise.all([closing, again])
    assert.deepEqual([await result, await late], ['closed', 'closed'])
    assert.equal(manager.current(), null)
    if (operation === 'close') {
      const opened = await manager.restore(undefined, { online: false })
      assert.notEqual(opened.client, c)
      await c.close()
      assert.equal(manager.current()?.client, opened.client)
    } else assert.deepEqual(await manager.list(), [])
    assert.equal(requests.filter((r) => r.path === '/push/preferences').length, 1)
    assert.equal(
      requests.filter((r) => r.path === '/auth/native/revoke').length,
      operation === 'logout' ? 1 : 0,
    )
  }
})

test('旧账号资料无法持久化时交接失败，恢复存储后可重试', async (t) => {
  const opts = settings(t),
    encrypt = opts.safeStorage.encryptString
  const a = await fixture(t, ({ path, method, body }, { user }) => {
    if (path === '/me' && method === 'PATCH') return { user: { ...user, ...body } }
  })
  const b = await fixture(t),
    manager = desktop.createAccountManager(opts)
  t.after(() => manager.close())
  const login = (x) => manager.login({ ...x.target, email: x.user.email, password: '测试' })
  const target = await login(b),
    old = await login(a)
  opts.safeStorage.encryptString = (value) => {
    if (value.includes('待保存')) throw Error('模拟写入失败')
    return encrypt(value)
  }
  await old.client.account.updateProfile({ nickname: '待保存' })
  await assert.rejects(manager.switchTo(target.account.key))
  assert.equal(manager.current()?.client, old.client)
  assert.deepEqual(await old.client.messages.pending(), [])
  opts.safeStorage.encryptString = encrypt
  assert.equal((await manager.list())[0].key, old.account.key)
  assert.equal((await manager.switchTo(target.account.key)).account.key, target.account.key)
})

test('桌面目标账号验证失败保留旧账号，交接前不投递积压消息', { timeout: 8000 }, async (t) => {
  const manager = desktop.createAccountManager(settings(t))
  t.after(() => manager.close())
  const cid = uid(),
    posted = Promise.withResolvers()
  let pending = false,
    blocked = false,
    verified = false
  const target = await fixture(t, async ({ path, body }, { user }) => {
    if (path === '/me' && blocked) return { statusCode: 503, code: 'network' }
    if (path === '/me' && pending) verified = true
    if (path === '/conversations/' + cid + '/messages') {
      posted.resolve({ beforeClose: !closed, verified, key: body.client_message_id })
      return {
        message: {
          ...body,
          id: uid(),
          sender: { type: 'user', id: user.id },
          seq: 1,
          conversation_id: cid,
        },
      }
    }
  })
  const other = await fixture(t)
  const login = (x) => manager.login({ ...x.target, email: x.user.email, password: '测试' })
  const a = await login(target)
  await a.client.setOnline(false)
  const b = await login(other)
  let closed = false
  pending = blocked = true
  await assert.rejects(manager.switchTo(a.account.key), { code: 'network' })
  assert.equal(manager.current().account.key, b.account.key)
  assert.equal(closed, false)
  assert.deepEqual(await b.client.messages.pending(), [])
  blocked = false
  const offline = await manager.switchTo(a.account.key, { online: false })
  const task = await offline.client.messages.send({
    conversationId: cid,
    body: { type: 'text', content: '等待交接' },
  })
  const previous = await manager.switchTo(b.account.key)
  const close = previous.client.close
  previous.client.close = async () => {
    // 模拟上一个账号还有安全存储写入需要等待。
    await Promise.race([posted.promise, new Promise((r) => setTimeout(r, 300))])
    await close()
    closed = true
  }
  const active = await manager.switchTo(a.account.key)
  assert.deepEqual(await posted.promise, {
    beforeClose: false,
    verified: true,
    key: task.client_message_id,
  })
  assert.equal(active.account.key, a.account.key)
})

test('跨服务器切换会拒绝旧查询，失效的凭据不能继续承接业务请求', async (t) => {
  const gate = Promise.withResolvers(),
    atServer = Promise.withResolvers()
  const first = await fixture(t, async ({ path }) => {
    if (path === '/push/status') {
      atServer.resolve()
      await gate.promise
      return { name: '甲' }
    }
  })
  let expired = false
  const next = await fixture(t, ({ path }) => {
    if (path === '/push/status') return expired ? { statusCode: 401 } : { name: '乙' }
    if (path === '/auth/native/refresh') return { statusCode: 401 }
  })
  const manager = desktop.createAccountManager(settings(t))
  t.after(() => manager.close())
  const login = ({ target, user }) => manager.login({ ...target, email: user.email, password: '测试' })
  const old = await login(first)
  const query = { method: 'GET', path: '/push/status' }
  const slow = old.client.request(query).catch((e) => e.code)
  await atServer.promise
  const active = await login(next)
  gate.resolve()
  assert.equal(await slow, 'closed')
  await assert.rejects(old.client.request(query), { code: 'closed' })
  assert.deepEqual(await active.client.request(query), { name: '乙' })
  expired = true
  let events = 0
  active.client.subscribe((e) => {
    if (e.name === 'auth.expired') events++
  })
  await assert.rejects(active.client.request(query), { code: 'unauthorized' })
  await assert.rejects(active.client.request(query), { code: 'unauthorized' })
  assert.equal(events, 1)
  assert.equal(manager.current(), null)
  assert.deepEqual(
    (await manager.list()).map((a) => a.key),
    [old.account.key],
  )
})
const uid = () => crypto.randomUUID()
const expires = (seconds) => new Date(Date.now() + seconds * 1000).toISOString()
const credential = (suffix = 'one', ttl = 3600) => ({
  token: 'access-' + suffix,
  expires_at: expires(ttl),
  refresh_token: 'renew-' + suffix,
  refresh_expires_at: expires(86400),
  refresh_absolute_expires_at: expires(172800),
})
const info = {
  app_name: '测试',
  organization_name: '研发部',
  email_code_login_enabled: true,
  password_login_enabled: true,
  third_party_providers: [{ key: 'work', name: '企业登录' }],
}
async function fixture(t, respond) {
  const id = uid(),
    requests = [],
    session = credential()
  const user = { id, email: 'sdk@example.test', name: '甲' }
  const http = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let raw = ''
    for await (const b of req) raw += b
    const request = {
      path: url.pathname.slice('/api/client'.length),
      body: raw ? JSON.parse(raw) : null,
      method: req.method,
      headers: req.headers,
    }
    requests.push(request)
    let result = await respond?.(request, { user, session })
    if (result === undefined) {
      switch (request.path) {
        case '/info':
          result = info
          break
        case '/auth/login':
        case '/auth/email-code/login':
          result = { user, mobile_session: session }
          break
        case '/auth/email-code/request':
          result = { expires_in_seconds: 900, retry_after_seconds: 60 }
          break
        case '/auth/native/exchange':
          result = session
          break
        case '/me':
          result = { user }
          break
        case '/v2/sync/state':
          result = { conversations: [], has_more: false }
          break
        default:
          result = {}
      }
    }
    if (result.statusCode) {
      res.writeHead(result.statusCode, result.headers ?? {})
      res.end(JSON.stringify({ success: false, error: { code: result.code } }))
      return
    }
    res.end(JSON.stringify({ success: true, data: result }))
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => {
    http.closeAllConnections()
    http.close()
  })
  const target = { serverUrl: 'http://127.0.0.1:' + http.address().port, serverId: 'local' }
  return { target, user, session, requests, http }
}
test('服务发现、邮箱发送冷却和原生登录仅使用必要字段，密码入口仍可用', async (t) => {
  const { target, user, requests, session } = await fixture(t)
  const auth = createAuth(target)
  assert.deepEqual((await auth.getInfo()).thirdPartyProviders, [{ name: '企业登录', key: 'work' }])
  assert.deepEqual(await auth.requestEmailCode(user.email), {
    expiresInSeconds: 900,
    retryAfterSeconds: 60,
  })
  await assert.rejects(auth.requestEmailCode(user.email.toUpperCase()), { code: 'rate_limited' })
  await assert.rejects(auth.login({ email: user.email, code: '123' }), { code: 'invalid_secret' })
  const result = await auth.login({ email: user.email, code: '01234567' })
  assert.equal(result.userId, user.id)
  assert.deepEqual(result.session, session)
  assert.deepEqual(await login({ ...target, email: user.email, password: '测试密码' }), {
    ...target,
    userId: user.id,
    session,
  })
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/info', '/auth/email-code/request', '/auth/email-code/login', '/me', '/auth/login', '/me'],
  )
  assert.deepEqual(requests[2].body, { email: user.email, code: '01234567' })
  assert.equal(requests[2].headers['x-magicchat-native-session'], '2')
  assert.equal(requests[2].headers.origin, undefined)
  assert.equal(requests[3].headers.authorization, 'Bearer ' + session.token)
})
test('原生登录区分验证码拒绝、会话缺失、格式异常及身份复核失败，均不重放验证码', async (t) => {
  for (const [loginStage, code] of [
    ['request', 'unauthorized'],
    ['missing_session', 'invalid_session'],
    ['session', 'invalid_session'],
    ['identity', 'unauthorized'],
  ]) {
    const { target, user, requests } = await fixture(t, ({ path }, { user }) => {
      if (path === '/auth/email-code/login') {
        if (loginStage === 'request') return { statusCode: 401, code: 'invalid_code' }
        if (loginStage === 'missing_session') return { user }
        if (loginStage === 'session') return { user, mobile_session: { token: 'test-private' } }
      }
      if (path === '/me') return { statusCode: 401 }
    })
    await assert.rejects(createAuth(target).login({ email: user.email, code: '01234567' }), (e) => {
      assert.equal(e.loginStage, loginStage)
      assert.equal(e.code, code)
      assert.doesNotMatch(JSON.stringify(e), /test-private|01234567|sdk@example/)
      return true
    })
    assert.deepEqual(
      requests.map((r) => r.path),
      loginStage === 'identity'
        ? ['/auth/email-code/login', '/me', '/auth/native/revoke']
        : ['/auth/email-code/login'],
    )
  }
})
test('原生本人复核使用固定路径且不缓存，兼容缓冲文本 BOM，失败时只撤销一次', async (t) => {
  const server = { serverId: 'test', serverUrl: 'https://example.test/base' }
  const id = uid(), email = 'fixture@example.test'
  let variant = 'ok'
  const paths = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname
    paths.push(path)
    let text
    if (path.endsWith('/login')) {
      const user = variant === 'login_id' ? {} : { id }
      text = JSON.stringify({ success: true, data: { user, mobile_session: credential() } })
    } else if (path.endsWith('/me')) {
      assert.equal(url, server.serverUrl + '/api/client/me')
      assert.equal(options.method, 'GET')
      assert.equal(options.cache, undefined)
      assert.match(options.headers['Cache-Control'], /no-store/)
      assert.equal(options.headers.Authorization, 'Bearer access-one')
      const user = { id: variant === 'me_id' ? 'private-invalid' : variant === 'mismatch' ? uid() : id }
      text = '\uFEFF' + JSON.stringify({ success: true, data: variant === 'data' ? null : { user } })
      if (variant === 'json') text = '<html>private-invalid</html>'
      if (variant === 'size') text = 'x'.repeat(131073)
    } else text = '{"success":true,"data":{}}'
    return { status: 200, ok: true, text: async () => text }
  })
  const auth = createAuth(server)
  for (variant of ['ok', 'login_id', 'me_id', 'data', 'json', 'size', 'mismatch']) {
    paths.length = 0
    const attempt = auth.login({ email, code: '01234567' })
    if (variant === 'ok') assert.equal((await attempt).userId, id)
    else {
      await assert.rejects(attempt, (error) => {
        assert.equal(error.loginStage, 'identity')
        assert.equal(error.code, variant === 'mismatch' ? 'account_mismatch' : 'bad_response')
        if (variant !== 'mismatch') assert.equal(error.responseIssue, variant)
        assert.doesNotMatch(JSON.stringify(error), /private-invalid|access-one|01234567|fixture@example/)
        return true
      })
    }
    assert.equal(paths.filter((p) => p.endsWith('/login')).length, 1)
    assert.equal(paths.filter((p) => p.endsWith('/revoke')).length, variant === 'ok' ? 0 : 1)
  }
})

test('系统浏览器登录只在服务端明确支持时启用，走原生授权码兑换和身份复核', async (t) => {
  const { target, user, requests } = await fixture(t, ({ path }) => {
    if (path === '/info') return { ...info, desktop_browser_login: true }
    if (path.endsWith('/desktop/redeem'))
      return { token: 'temporary', redirect: '/init?desktop-auth=complete' }
  })
  const auth = createAuth(target)
  const login = await auth.loginWithThirdParty('work', async ({ desktopBrowser }) => {
    assert.equal(
      desktopBrowser.startUrl,
      target.serverUrl + '/api/client/auth/third-party/work/desktop/start',
    )
    return desktopBrowser.redeem('one-time-code', 'only-in-main')
  })
  assert.equal(login.userId, user.id)
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/info', '/auth/third-party/work/desktop/redeem', '/auth/native/exchange', '/me'],
  )
  assert.deepEqual(requests[1].body, { code: 'one-time-code', code_verifier: 'only-in-main' })
  assert.equal(requests[1].headers.cookie, undefined)
  assert.equal(requests[1].headers['x-magicchat-native-session'], '2')
  assert.equal(requests[2].headers.authorization, 'Bearer temporary')
})

test('第三方登录限制提供方与回跳地址，交换失败撤销临时会话', async (t) => {
  let fail = false
  const { target, user, requests } = await fixture(t, ({ path }) =>
    fail && path === '/auth/native/exchange' ? { statusCode: 401 } : undefined,
  )
  const auth = createAuth(target)
  await assert.rejects(
    auth.loginWithThirdParty('other', () => assert.fail()),
    { code: 'invalid_provider' },
  )
  await assert.rejects(
    auth.loginWithThirdParty('work', async () => ({
      callbackUrl: target.serverUrl + '/wrong',
      token: 'temp',
    })),
    { code: 'invalid_callback' },
  )
  const open = async ({ startUrl, callbackUrl, desktopBrowser }) => {
    assert.equal(desktopBrowser, undefined)
    const start = new URL(startUrl)
    assert.equal(start.origin, target.serverUrl)
    assert.equal(start.pathname, '/api/client/auth/third-party/work/start')
    assert.equal(start.searchParams.get('redirect'), '/init?desktop-auth=complete')
    return { callbackUrl, token: 'temp' }
  }
  assert.equal((await auth.loginWithThirdParty('work', open)).userId, user.id)
  assert.equal(requests.find((r) => r.path.endsWith('exchange')).headers.authorization, 'Bearer temp')
  fail = true
  await assert.rejects(auth.loginWithThirdParty('work', open), { code: 'unauthorized' })
  assert.equal(requests.at(-1).path, '/auth/logout')
  assert.equal(requests.at(-1).headers.authorization, 'Bearer temp')
})
test('登录身份冲突撤销新凭据，限流及登录禁用不泄漏原文', async (t) => {
  const { target, user, requests, session } = await fixture(t, ({ path }) => {
    if (path === '/me') return { user: { id: uid() } }
    if (path === '/auth/email-code/request') return { statusCode: 429, headers: { 'Retry-After': '30' } }
    if (path === '/info') return { ...info, password_login_enabled: false }
  })
  const auth = createAuth(target)
  await assert.rejects(auth.login({ email: user.email, password: '测试' }), { code: 'account_mismatch' })
  assert.deepEqual(requests.at(-1).body, { refresh_token: session.refresh_token })
  assert.equal(requests.at(-1).path, '/auth/native/revoke')
  await assert.rejects(auth.requestEmailCode(user.email), { code: 'rate_limited', retryAfterSeconds: 30 })
  await auth.getInfo()
  await assert.rejects(auth.login({ email: user.email, password: '测试' }), { code: 'method_disabled' })
  assert.throws(() => createAuth({ ...target, serverUrl: 'http://example.test' }), {
    code: 'invalid_server',
  })
})

test('只有可信操作映射能选择宿主路由，认证仍绑定当前账号周期', async t => {
 const { target, user, requests } = await fixture(t, ({ path }) => {
  if (path === '/push/grants') return { accepted: true }
 })
 const manager = desktop.createAccountManager({
  ...settings(t),
  applicationRoute: operation => {
   if (operation !== 'registerApplicationDevice') throw Object.assign(Error('request_not_allowed'), { code: 'request_not_allowed' })
   return { scope: 'host', method: 'PUT', path: '/push/grants', body: { installation_id: 'device' } }
  },
 })
 t.after(() => manager.close())
 const { client } = await manager.login({ ...target, email: user.email, password: '测试' })
 const raw = await manager.requestApplicationJSON(client, 'registerApplicationDevice')
 assert.equal(JSON.parse(raw).data.accepted, true)
 await assert.rejects(manager.requestApplicationJSON(client, { scope: 'host', path: '/auth/logout' }), { code: 'request_not_allowed' })
 await client.setOnline(false)
 await assert.rejects(manager.requestApplicationJSON(client, 'registerApplicationDevice'), { code: 'offline' })
 assert.equal(requests.filter(r => r.path === '/push/grants').length, 1)
})
