import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '../dist/typescript/index.js'
import { desktopHost } from '../dist/hosts/desktop.js'
import { DatabaseSync, backup } from 'node:sqlite'
import { readdirSync } from 'node:fs'
const uid = () => crypto.randomUUID()
const svg =
  '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><title>头像</title>' +
  '<defs><linearGradient id="a"><stop offset="0" stop-color="#07C160"/></linearGradient></defs>' +
  '<circle cx="16" cy="16" r="16" fill="url(#a)"/></svg>'
const image = Buffer.alloc(30)
image.write('RIFF')
image.writeUInt32LE(22, 4)
image.write('WEBPVP8X', 8)
image.writeUInt32LE(10, 16)
image[24] = 255
image[27] = 255
async function setup(t, svgBody = svg) {
  const directory = mkdtempSync(join(tmpdir(), 'sdk-avatars-')),
    user = uid(),
    group = uid(),
    app = uid(),
    requests = [],
    clients = []
  const rows = new Map([
    [user, { id: user, name: '甲', avatar: '/assets/avatars/builtin/01.webp', version: 1 }],
    [
      group,
      { id: group, name: '群', visibility: 'public', avatar: '/assets/groups/g.webp', version: 1 },
    ],
    [app, { id: app, name: '应用', avatar: '/assets/apps/a.webp', version: 1 }],
  ])
  const started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    profileStarted = Promise.withResolvers(),
    profileRelease = Promise.withResolvers()
  let holdProfile = false
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      path = url.pathname
    const json = (data) => res.end(JSON.stringify({ success: true, data }))
    if (path.startsWith('/assets/')) {
      requests.push({ path, headers: req.headers })
      if (path.endsWith('slow.webp')) {
        started.resolve()
        await release.promise
      }
      if (path.endsWith('bad.webp')) {
        res.setHeader('Content-Type', 'image/webp')
        res.end('<html>不是图片</html>')
        return
      }
      if (path.endsWith('mislabeled.gif')) {
        res.setHeader('Content-Type', 'image/png')
        res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'))
        return
      }
      if (path.endsWith('.svg')) {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8')
        res.end(svgBody)
        return
      }
      if (path.endsWith('redirect.webp')) {
        res.writeHead(302, { location: '/assets/other.webp' })
        res.end()
        return
      }
      res.setHeader('Content-Type', 'image/webp')
      res.end(image)
      return
    }
    if (path === '/api/client/me') {
      if (req.method === 'PATCH') {
        let body = ''
        for await (const data of req) body += data
        rows.set(user, {
          ...rows.get(user),
          ...JSON.parse(body),
          version: rows.get(user).version + 1,
        })
      }
      return json({ user: rows.get(user) })
    }
    if (path.startsWith('/api/client/v2/resolve/')) {
      let raw = ''
      for await (const data of req) raw += data
      const ids = JSON.parse(raw).items.map((x) => x.id),
        kind = path.split('/').pop()
      const result = {
        [kind]: ids.flatMap((id) => (rows.has(id) ? [rows.get(id)] : [])),
        unchanged: [],
        removed: ids.filter((id) => !rows.has(id)),
        deferred: [],
      }
      if (holdProfile) {
        profileStarted.resolve()
        await profileRelease.promise
      }
      return json(result)
    }
    return json({ conversations: [], has_more: false })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const start = async (online = true, serverId = 'one') => {
    const c = await createClient({
      online,
      serverId,
      serverUrl: 'http://127.0.0.1:' + server.address().port,
      userId: user,
      host: desktopHost({ directory, session: { token: 'only-for-test' } }),
    })
    clients.push(c)
    await c.start()
    return c
  }
  t.after(async () => {
    release.resolve()
    for (const c of clients) await c.close()
    server.closeAllConnections()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return {
    start,
    user,
    group,
    app,
    rows,
    requests,
    started,
    release,
    directory,
    hold: () => {
      holdProfile = true
    },
    profileStarted,
    profileRelease,
  }
}
test('本人换头像后，未完成的旧资料请求不能恢复旧图，离线重开仍为新图', async (t) => {
  const { start, user, requests, hold, profileStarted, profileRelease } = await setup(t)
  const c = await start()
  const first = await c.avatars.get('user', user)
  hold()
  const old = c.contacts.getUser(user, { refresh: true }).catch((e) => e.code)
  await profileStarted.promise
  const next = '/assets/avatars/builtin/12.webp'
  await c.account.updateProfile({ avatar: next, nickname: '新名字' })
  assert.equal(await c.avatars.get('user', user, { cacheOnly: true }), null)
  profileRelease.resolve()
  assert.equal(await old, 'stale_profile')
  const fresh = await c.avatars.get('user', user)
  assert.notEqual(fresh.localUri, first.localUri)
  assert.equal(requests.at(-1).path, next)
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.contacts.getUser(user)).nickname, '新名字')
  assert.equal((await offline.avatars.get('user', user)).localUri, fresh.localUri)
})
test('v4 升级增加头像索引，不重建或丢弃原有账号数据', async (t) => {
  const { directory, user, start } = await setup(t)
  const c = await start(false)
  await c.close()
  const old = new DatabaseSync(':memory:')
  const file = join(directory, readdirSync(directory)[0], 'client.db')
  for (const name of ['001_base', '002_attachments', '003_contacts', '004_read_and_search'])
    old.exec(readFileSync('core/src/store/migrations/' + name + '.sql', 'utf8'))
  assert.equal(old.prepare('pragma user_version').get().user_version, 4)
  old
    .prepare('INSERT INTO drafts VALUES(?,?,0)')
    .run(Buffer.from(user.replaceAll('-', ''), 'hex'), JSON.stringify({ content: '保留' }))
  await backup(old, file)
  old.close()
  const upgraded = await start(false)
  assert.equal((await upgraded.drafts.get(user)).content, '保留')
  assert.equal((await upgraded.avatars.getUsage()).count, 0)
  await upgraded.close()
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('pragma user_version').get().user_version, 9)
  } finally {
    db.close()
  }
})
test('头像按文件版本独立持有，清缓存和新版本发布不能提前删除旧图', async (t) => {
  const { start, user } = await setup(t)
  const c = await start()
  assert.equal(await c.avatars.acquire('user', user, { cacheOnly: true }), null)
  const [a, b] = await Promise.all([
    c.avatars.acquire('user', user),
    c.avatars.acquire('user', user),
  ])
  assert.equal(a.localUri, b.localUri)
  assert.equal(await c.avatars.remove('user', user), false)
  assert.equal((await c.avatars.clearCache()).removed, 0)
  const fresh = await c.avatars.acquire('user', user, { refresh: true })
  assert.notEqual(a.localUri, fresh.localUri)
  await a.release()
  await a.release()
  await c.storage.clearCache()
  assert.deepEqual(readFileSync(new URL(b.localUri)), image)
  await b.release()
  assert.throws(() => readFileSync(new URL(b.localUri)), { code: 'ENOENT' })
  assert.deepEqual(readFileSync(new URL(fresh.localUri)), image)
  await fresh.release()
  assert.equal((await c.avatars.clearCache()).removed, 1)
})

test('三类头像独立缓存、并发合并、文件损坏重取及按账号离线隔离', async (t) => {
  const { start, user, group, app, requests } = await setup(t)
  const c = await start()
  assert.equal(await c.avatars.get('user', user, { cacheOnly: true }), null)
  const all = await Promise.all(Array.from({ length: 12 }, () => c.avatars.get('user', user)))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, undefined)
  assert.equal(requests[0].headers.cookie, undefined)
  assert.ok(all.every((a) => a.localUri === all[0].localUri))
  assert.deepEqual(readFileSync(new URL(all[0].localUri)), image)
  writeFileSync(new URL(all[0].localUri), '坏')
  const fixed = await c.avatars.get('user', user)
  assert.notEqual(fixed.localUri, all[0].localUri)
  await c.avatars.get('group', group)
  await c.avatars.get('app', app)
  assert.equal((await c.avatars.getUsage()).count, 3)
  assert.equal((await c.attachments.getUsage()).count, 0)
  await c.attachments.clearCache()
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.avatars.get('user', user)).localUri, fixed.localUri)
  const other = await start(false, 'two')
  assert.equal(await other.avatars.get('user', user, { cacheOnly: true }), null)
  assert.equal(await offline.avatars.remove('group', group), true)
  assert.equal((await offline.avatars.clearCache()).removed, 2)
  assert.equal(requests.length, 4)
})
test('新资料使旧下载失效，不发布旧图；无权或无头像不返回历史文件', async (t) => {
  const { start, user, app, rows, started, release } = await setup(t)
  rows.get(user).avatar = '/assets/slow.webp'
  const c = await start(),
    first = c.avatars.get('user', user).catch((e) => e.code)
  await started.promise
  rows.set(user, { id: user, version: 2, name: '新', avatar: '/assets/new.webp' })
  await c.contacts.getUser(user, { refresh: true })
  release.resolve()
  assert.equal(await first, 'stale_avatar')
  assert.ok(await c.avatars.get('user', user))
  await c.avatars.get('app', app)
  rows.delete(app)
  await c.contacts.getApp(app, { refresh: true })
  assert.equal(await c.avatars.get('app', app, { cacheOnly: true }), null)
  rows.set(user, { id: user, version: 3, name: '新', avatar: '' })
  await c.contacts.getUser(user, { refresh: true })
  assert.equal(await c.avatars.get('user', user), null)
  await c.close()
  const offline = await start(false)
  assert.equal((await offline.avatars.getUsage()).count, 0)
})
test('手动刷新重新确认资料来源；相同地址重新下载，清理后迟到的响应不重新入库', async (t) => {
  const { start, user, requests, rows, started, release } = await setup(t)
  const c = await start(),
    old = await c.avatars.get('user', user)
  const newer = await c.avatars.get('user', user, { refresh: true })
  assert.notEqual(old.localUri, newer.localUri)
  assert.equal(requests.length, 2)
  rows.set(user, { id: user, version: 2, avatar: '/assets/slow.webp' })
  const pending = c.avatars.get('user', user, { refresh: true }).catch((e) => e.code)
  await started.promise
  await c.avatars.clearCache()
  release.resolve()
  assert.equal(await pending, 'stale_avatar')
  assert.equal((await c.avatars.getUsage()).count, 0)
})
test('群换图失败保留旧文件，离线可读，成功后替换，撤权即失效', async (t) => {
  const { start, group, rows } = await setup(t)
  const c = await start()
  const old = await c.avatars.get('group', group)
  rows.set(group, { ...rows.get(group), avatar: '/assets/bad.webp', version: 2 })
  await c.contacts.getGroup(group, { refresh: true })
  assert.equal(await c.avatars.get('group', group, { cacheOnly: true }), null)
  const fallback = await c.avatars.get('group', group)
  assert.equal(fallback.localUri, old.localUri)
  assert.equal(fallback.stale, true)
  await c.close()
  const offline = await start(false)
  const cached = await offline.avatars.get('group', group)
  assert.equal(cached.localUri, old.localUri)
  assert.equal(cached.stale, true)
  await offline.close()
  const next = await start()
  rows.set(group, { ...rows.get(group), avatar: '/assets/new.webp', version: 3 })
  await next.contacts.getGroup(group, { refresh: true })
  const fresh = await next.avatars.get('group', group)
  assert.notEqual(fresh.localUri, old.localUri)
  assert.ok(!fresh.stale)
  rows.delete(group)
  await next.contacts.getGroup(group, { refresh: true })
  assert.equal((await next.avatars.getUsage()).count, 0)
})

test('真实 GIF 即使标成 PNG 也按 GIF 缓存，离线重开不重新下载', async (t) => {
  const { start, user, rows, requests } = await setup(t)
  rows.get(user).avatar = '/assets/mislabeled.gif'
  const c = await start()
  const loaded = await c.avatars.get('user', user)
  assert.equal(loaded.contentType, 'image/gif')
  assert.equal(readFileSync(new URL(loaded.localUri)).subarray(0, 6).toString(), 'GIF89a')
  await c.close()
  const offline = await start(false)
  assert.deepEqual(await offline.avatars.get('user', user, { cacheOnly: true }), loaded)
  assert.equal(requests.length, 1)
})

test('完整静态 SVG 通过原头像缓存，在同账号离线复用，不发送凭据', async (t) => {
  const { start, user, rows, requests } = await setup(t)
  rows.get(user).avatar = '/assets/avatar.svg'
  const c = await start()
  const avatar = await c.avatars.get('user', user)
  assert.equal(avatar.contentType, 'image/svg+xml')
  assert.equal(readFileSync(new URL(avatar.localUri), 'utf8'), svg)
  assert.equal(avatar.sizeBytes, Buffer.byteLength(svg))
  await c.close()
  const offline = await start(false)
  assert.deepEqual(await offline.avatars.get('user', user), avatar)
  const other = await start(false, 'two')
  assert.equal(await other.avatars.get('user', user, { cacheOnly: true }), null)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, undefined)
  assert.equal(requests[0].headers.cookie, undefined)
})

test('不可信 SVG、非法 UTF-8 和超限 SVG 不能提交到头像缓存', async (t) => {
  for (const data of [
    svg.replace('</svg>', ' '.repeat(32768) + '<script>bad()</script></svg>'),
    '<svg><image href="https://example.test/private"/></svg>',
    Buffer.concat([Buffer.from('<svg><title>'), Buffer.from([255]), Buffer.from('</title></svg>')]),
    svg + ' '.repeat(256 * 1024),
  ]) {
    const { start, user, rows } = await setup(t, data)
    rows.get(user).avatar = '/assets/invalid.svg'
    const c = await start()
    await assert.rejects(c.avatars.get('user', user), { code: 'invalid_avatar' })
    assert.equal(await c.avatars.get('user', user, { cacheOnly: true }), null)
    assert.equal((await c.avatars.getUsage()).count, 0)
    await c.close()
  }
})

test('拒绝错误文件内容、重定向和非网络 URL', async (t) => {
  const { start, user, rows, requests } = await setup(t),
    c = await start()
  for (const source of ['/assets/bad.webp', '/assets/redirect.webp', 'file:///invalid']) {
    const profile = rows.get(user)
    profile.avatar = source
    profile.version++
    await c.contacts.getUser(user, { refresh: true })
    await assert.rejects(c.avatars.get('user', user))
  }
  assert.equal((await c.avatars.getUsage()).count, 0)
  assert.equal(requests.length, 2)
})
