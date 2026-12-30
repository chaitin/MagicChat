import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const root = resolve('dist')
const fileId = crypto.randomUUID(),
  uploadId = crypto.randomUUID()
let fileRequests = 0,
  avatarRequests = 0
let deviceRequests = 0
const remoteId = crypto.randomUUID()
const remoteSticker = { id: remoteId, name: '跨域图片', url: 'https://assets.example.test/mygod-public/stickers/' + remoteId + '.webp' }
let currentUser,
  switchDuringResponse,
  requests = 0
const server = createServer(async (req, res) => {
  if (req.url === '/api/client/push/presence') {
    deviceRequests++
    res.writeHead(400)
    res.end()
    return
  }
  if (req.url === '/api/client/me/stickers') {
    const builtin = { id: 'builtin:0002', name: '收到', url: '/assets/sticker.webp' }
    if (req.method === 'GET') {
      res.end(JSON.stringify({ success: true, data: { builtin_items: [builtin], items: [remoteSticker] } }))
      return
    }
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const form = await new Response(Buffer.concat(parts), {
      headers: { 'content-type': req.headers['content-type'] },
    }).formData()
    assert.equal(form.get('name'), '上传表情')
    assert.equal(form.get('file').type, 'image/webp')
    res.end(JSON.stringify({ success: true, data: { id: crypto.randomUUID(), name: '上传表情', url: '/assets/not-needed.webp' } }))
    return
  }
  if (req.url === '/assets/sticker.webp') {
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.authorization, undefined)
    res.setHeader('content-type', 'image/webp')
    res.end(Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'))
    return
  }
  if (req.url === '/assets/user.webp') {
    avatarRequests++
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.authorization, undefined)
    if (avatarRequests === 2) {
      res.setHeader('content-type', 'image/svg+xml')
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="12"/></svg>')
      return
    }
    res.setHeader('content-type', 'image/webp')
    res.end(Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'))
    return
  }
  if (req.url === '/api/client/auth/email-code/login') {
    assert.equal(req.headers['x-magicchat-native-session'], undefined)
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).code, '01234567')
    res.end(
      JSON.stringify({
        success: true,
        data: { user: { id: currentUser }, mobile_session: { token: 'not-for-browser' } },
      }),
    )
    return
  }
  if (req.url === '/api/client/v2/sync/contacts') {
    res.end(
      JSON.stringify({
        success: true,
        data: {
          user_ids: [currentUser],
          joined_group_ids: [],
          public_group_ids: [],
          app_ids: [],
          owned_app_ids: [],
        },
      }),
    )
    return
  }
  if (req.url === '/api/client/temporary-files/read-urls') {
    res.end(
      JSON.stringify({
        success: true,
        data: {
          urls: [
            {
              file_id: fileId,
              size_bytes: 5,
              url: 'http://127.0.0.1:' + server.address().port + '/file',
            },
          ],
        },
      }),
    )
    return
  }
  if (req.url === '/file') {
    fileRequests++
    res.end('hello')
    return
  }
  if (req.url === '/api/client/temporary-files') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const form = await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': req.headers['content-type'] },
    }).formData()
    const size_bytes = form.get('file').size
    res.end(JSON.stringify({ success: true, data: { file: { id: uploadId, size_bytes } } }))
    return
  }
  if (req.url === '/api/client/me') {
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify({ success: true, data: { user: { id: currentUser } } }))
    return
  }
  if (req.url === '/api/client/push/status') {
    assert.equal(req.headers.authorization, undefined)
    const owner = currentUser
    if (switchDuringResponse) currentUser = switchDuringResponse
    res.end(JSON.stringify({ success: true, data: { owner } }))
    return
  }
  if (req.url === '/api/client/v2/resolve/apps') {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const apps = JSON.parse(raw).items.map(({ id }) => ({ id, version: 1, name: '合成应用', online: true }))
    res.end(JSON.stringify({ success: true, data: { apps, removed: [], unchanged: [], deferred: [] } }))
    return
  }
  if (req.url === '/api/client/v2/resolve/users') {
    requests++
    let raw = ''
    for await (const chunk of req) raw += chunk
    const id = JSON.parse(raw).items[0].id
    if (switchDuringResponse) currentUser = switchDuringResponse
    res.end(
      JSON.stringify({
        success: true,
        data: {
          users: [{ id, name: '切换后的资料', avatar: '/assets/user.webp', version: 1 }],
          removed: [],
          unchanged: [],
          deferred: [],
        },
      }),
    )
    return
  }
  if (req.url === '/') {
    res.end('<!doctype html><title>SDK 验证</title>')
    return
  }
  const file = resolve(root, '.' + new URL(req.url, 'http://localhost').pathname)
  if (!file.startsWith(root + sep)) {
    res.writeHead(404)
    res.end()
    return
  }
  try {
    const data = await readFile(file)
    res.setHeader(
      'content-type',
      extname(file) === '.wasm' ? 'application/wasm' : 'text/javascript',
    )
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, headless: true })
  const context = await browser.newContext()
  const origin = 'http://127.0.0.1:' + server.address().port
  const publicRequests = []
  await context.addCookies([{ name: 'test_cookie', value: 'never-send', url: remoteSticker.url }])
  await context.route(remoteSticker.url, async (route) => {
    publicRequests.push(await route.request().allHeaders())
    await route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': origin, 'content-type': 'image/webp' },
      body: Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'),
    })
  })
  const page = await context.newPage()
  page.on('pageerror', (err) => console.error(err.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  await page.goto('http://127.0.0.1:' + server.address().port)
  currentUser = crypto.randomUUID()
  const account = await page.evaluate(async () => {
    const { createWebRuntime } = await import('/hosts/web.js')
    window.runtime = createWebRuntime({ serverId: 'test', serverUrl: location.origin })
    const { auth } = window.runtime
    const user = await auth.login({ email: 'sdk@example.test', code: '01234567' })
    const restored = await auth.restore()
    return {
      id: user.userId,
      restored: restored.userId,
      leak: 'session' in user || 'token' in user.user,
    }
  })
  assert.deepEqual(account, { id: currentUser, restored: currentUser, leak: false })
  const result = await page.evaluate(async () => {
    const { createClient } = await import('/typescript/index.js')
    const { host, auth } = window.runtime
    const target = {
      serverId: 'test',
      serverUrl: location.origin,
      userId: (await auth.restore()).userId,
      online: false,
      host,
    }
    const c = await createClient(target)
    await c.start()
    if(!c.speech.available) throw Error('复用 Worker 的 Host 未注入语音传输')
    const conversation = crypto.randomUUID()
    await c.drafts.save(conversation, { content: '重启仍可用' })
    const upload = await c.messages.sendFile({conversationId:conversation, source:new File(['preview'], 'selected.txt')})
    let locked = false
    try {
      await createClient(target)
    } catch (e) {
      locked = e.message === 'account_busy'
    }
    if ((await auth.workspaceIdentity()).userId !== target.userId) throw Error('工作区身份不一致')
    await c.close()
    if ((await auth.restore()).userId !== target.userId) throw Error('账号关闭后无法恢复身份')
    const second = await createClient(target)
    await second.start()
    const draft = await second.drafts.get(conversation)
    const preview = await second.attachments.acquire(upload.attachmentRef)
    try {
      if (!preview.localUri.startsWith('blob:') || await (await fetch(preview.localUri)).text() !== 'preview') {
        throw Error('重开后的离线暂存预览无效')
      }
    } finally { await preview.release() }
    await second.close()
    return { locked, draft }
  })
  assert.deepEqual(result, { locked: true, draft: { content: '重启仍可用' } })
  currentUser = crypto.randomUUID()
  const cached = await page.evaluate(
    async ({ currentUser, fileId }) => {
      const { webHost } = await import('/hosts/web.js')
      const { createClient } = await import('/typescript/index.js')
      const target = {
        userId: currentUser,
        serverId: 'media',
        serverUrl: location.origin,
        host: webHost(),
      }
      const c = await createClient(target)
      await c.start()
      if (c.state.current().lifecycle !== 'active' || !c.state.current().online) throw Error('Web 实例状态不正确')
      const denied = await c.request({method:'GET',path:'/not-allowed'}).catch(error=>error)
      if (denied.execution !== 'not_started' || denied.recovery !== 'none') throw Error('Web Worker 未传递执行证据')
      if(!c.speech.available) throw Error('独立 Worker 的 Host 未注入语音传输')
      await c.device.setForeground(false)
      await c.device.setForeground(true)
      const status = await c.request({ method: 'GET', path: '/push/status' })
      if (status.owner !== currentUser) throw new Error('推送状态请求身份不正确')
      await c.contacts.refresh()
      const users = await c.contacts.listUsers()
      if (users[0]?.id !== currentUser || users[0]?.pending) throw new Error('目录未正确同步')
      const initial = await c.avatars.get('user', currentUser)
      if (!initial?.localUri.startsWith('blob:') || initial.contentType !== 'image/webp')
        throw new Error('头像未正确缓存')
      const avatar = await c.avatars.get('user', currentUser, { refresh: true })
      if (avatar.contentType !== 'image/svg+xml') throw new Error('未按实际类型保存 SVG 头像')
      const photo = new Image()
      photo.src = avatar.localUri
      await photo.decode()
      if (photo.naturalWidth !== 32) throw new Error('SVG 头像未解码')
      const state = Promise.withResolvers()
      const stop = c.presence.watch('app', crypto.randomUUID(), (v) => {
        if (v.online !== null) state.resolve(v.online)
      }, state.reject)
      const timeout = setTimeout(() => state.reject(Error('Web 在线状态补查超时')), 8000)
      try {
        if ((await state.promise) !== true) throw Error('Web 应用在线状态不正确')
      } finally {
        clearTimeout(timeout)
        stop()
      }
      const file = await c.attachments.get(fileId)
      const { builtinItems, items } = await c.stickers.refresh()
      const remote = await c.stickers.getImage(items[0].id)
      if ((await (await fetch(remote.localUri)).blob()).type !== 'image/webp') throw new Error('跨域表情类型错误')
      const sticker = await c.stickers.acquireImage(builtinItems[0].id)
      const webp = await (await fetch(sticker.localUri)).blob()
      if (webp.type !== 'image/webp') throw new Error('表情文件类型错误')
      const added = await c.stickers.upload({ name: '上传表情', source: webp })
      if (added.syncPending) throw new Error('表情目录同步失败')
      await sticker.release()
      const first = await (await fetch(file.localUri)).text()
      const upload = await c.attachments.upload({ source: new File(['web'], 'example.txt') })
      await c.close()
      const offline = await createClient({ ...target, online: false })
      await offline.start()
      if ((await offline.contacts.listUsers())[0]?.id !== currentUser)
        throw new Error('目录未持久化')
      const restored = await offline.avatars.get('user', currentUser)
      const pinned = await offline.stickers.acquireImage(added.sticker.id)
      const cleared = await offline.stickers.clearCache()
      if (cleared.removed !== 2 || cleared.skipped !== 1) throw new Error('表情缓存保护失败')
      if ((await (await fetch(pinned.localUri)).blob()).size !== webp.size) throw new Error('离线表情不一致')
      await pinned.release()
      const cachedAvatar = await (await fetch(restored.localUri)).blob()
      if (cachedAvatar.type !== 'image/svg+xml' || cachedAvatar.size !== avatar.sizeBytes)
        throw new Error('离线头像内容不一致')
      await offline.avatars.clearCache()
      if ((await offline.avatars.get('user', currentUser, { cacheOnly: true })) !== null)
        throw new Error('头像未清理')
      const next = await offline.attachments.get(fileId),
        own = await offline.attachments.get(upload.fileId)
      const values = [
        first,
        await (await fetch(next.localUri)).text(),
        await (await fetch(own.localUri)).text(),
      ]
      const all = await offline.storage.clearCache()
      if (all.removed !== 3 || all.skipped !== 0 || !(await offline.stickers.list()).initialized)
        throw new Error('统一清理应移除图片但保留表情列表')
      await offline.close()
      return values
    },
    { currentUser, fileId },
  )
  assert.deepEqual(cached, ['hello', 'hello', 'web'])
  assert.equal(publicRequests.length, 1)
  assert.equal(publicRequests[0].origin, origin)
  assert.equal(publicRequests[0].cookie, undefined)
  assert.equal(publicRequests[0].authorization, undefined)
  assert.equal(fileRequests, 1)
  assert.equal(avatarRequests, 2)
  assert.equal(deviceRequests, 0)
  requests = 0
  currentUser = crypto.randomUUID()
  switchDuringResponse = crypto.randomUUID()
  const other = await browser.contexts()[0].newPage()
  await other.goto(page.url())
  await page.evaluate(async (userId) => {
    const { webHost } = await import('/hosts/web.js')
    const { createClient } = await import('/typescript/index.js')
    window.target = { serverId: 'web', serverUrl: location.origin, userId, host: webHost() }
    window.client = await createClient(window.target)
    await window.client.start()
  }, currentUser)
  const blocked = await other.evaluate(async () => {
    const { login } = await import('/hosts/web.js')
    return login({
      serverId: 'web',
      serverUrl: location.origin,
      email: 'second@example.test',
      password: 'test',
    }).catch((e) => e.message)
  })
  assert.equal(blocked, 'account_busy')
  const rejected = await page.evaluate(async () => {
    const id = crypto.randomUUID(),
      c = window.client
    const code = await c.contacts.getUser(id).catch((e) => e.code)
    await c.close()
    const { createClient } = await import('/typescript/index.js')
    const offline = await createClient({ ...window.target, online: false })
    await offline.start()
    const persisted = await offline.contacts.getUser(id).catch((e) => e.code)
    await offline.close()
    return { code, persisted }
  })
  assert.equal(requests, 1)
  assert.deepEqual(rejected, { code: 'account_mismatch', persisted: 'offline' })
  switchDuringResponse = crypto.randomUUID()
  const mismatch = await page.evaluate(async (userId) => {
    const { createClient } = await import('/typescript/index.js')
    const c = await createClient({ ...window.target, userId })
    try {
      await c.start()
      return await c.request({ method: 'GET', path: '/push/status' }).catch((e) => e.code)
    } finally {
      await c.close()
    }
  }, currentUser)
  assert.equal(mismatch, 'account_mismatch')
  const integration = await page.evaluate(async () => {
    const { createIntegrations } = await import('/typescript/integrations.js')
    const { integrationWorkerHost } = await import('/hosts/integrations.js')
    const client = await createIntegrations({
      serverId: 'web-integrations',
      serverUrl: location.origin,
      userId: crypto.randomUUID(),
      host: integrationWorkerHost(
        (receive, fail) => {
          const worker = new Worker('/hosts/integration-web-worker.js', { type: 'module' })
          worker.onmessage = (event) => receive(event.data)
          worker.onerror = fail
          worker.postMessage({ t: 'init', value: location.origin + '/core.wasm' })
          return worker
        },
        async () => ({
          url: 'https://docs.test/studio/',
          origins: ['https://docs.test'],
          identity_origin: 'https://chat.test',
          integrations: ['doc'],
        }),
      ),
    })
    const opened = await client.documents.open({
      integrationId: 'doc',
      resourceId: 'browser-resource',
    })
    await client.close()
    return opened.url
  })
  assert.equal(integration, 'https://docs.test/studio/docs/browser-resource')
  console.log('通过：Chromium Worker、WASM、SQLite OPFS 目录离线恢复与账号隔离。')
} finally {
  await browser?.close()
  server.close()
}
