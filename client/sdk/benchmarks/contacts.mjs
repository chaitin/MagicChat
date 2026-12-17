import { fork } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// 模拟服务和数据集只在父进程。子进程持有 SDK、Worker 与 SQLite，不保存列表副本。
if (process.send) {
  const [serverUrl, userId, groupId] = process.argv.slice(2)
  const { createClient } = await import('../dist/typescript/index.js')
  const { desktopHost } = await import('../dist/hosts/desktop.js')
  const directory = mkdtempSync(join(tmpdir(), 'im-contacts-rss-'))
  const sample = () => {
    global.gc()
    return process.memoryUsage.rss()
  }
  const mib = (n) => Number((n / 1048576).toFixed(1))
  const start = (online) =>
    createClient({
      serverId: 'bench',
      userId,
      serverUrl,
      online,
      host: desktopHost({ directory, session: { token: 'fixture' } }),
    })
  const baseline = sample()
  const c = await start(true)
  try {
    await c.start()
    const empty = sample()
    await c.contacts.refresh()
    assert.equal((await c.contacts.listUsers()).length, 10000)
    assert.equal((await c.contacts.listGroupMembers(groupId)).length, 10000)
    const loaded = sample()
    console.log(
      '独立进程 RSS（MiB）：加载 SDK 模块后',
      mib(baseline),
      '空账号启动',
      mib(empty),
      '万人目录及万人群',
      mib(loaded),
      '相对空账号增量',
      mib(loaded - empty),
    )
  } finally {
    await c.close()
    rmSync(directory, { recursive: true, force: true })
  }
} else {
  const ids = Array.from({ length: 10000 }, () => crypto.randomUUID()),
    group = crypto.randomUUID()
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const send = (data) => res.end(JSON.stringify({ success: true, data }))
    if (req.url.endsWith('/me')) return send({ user: { id: ids[0] } })
    if (req.url.endsWith('/sync/contacts'))
      return send({
        user_ids: ids,
        joined_group_ids: [group],
        public_group_ids: [],
        app_ids: [],
        owned_app_ids: [],
      })
    const base = { unchanged: [], removed: [], deferred: [] }
    if (req.url.endsWith('/resolve/users'))
      return send({
        ...base,
        users: JSON.parse(raw).items.map(({ id }) => ({
          id,
          name: '成员' + id.slice(0, 8),
          nickname: '',
          email: id.slice(0, 8) + '@example.test',
          phone: '',
          avatar: '',
          version: 1,
          online: false,
        })),
      })
    if (req.url.endsWith('/resolve/groups'))
      return send({
        ...base,
        groups: [
          {
            id: group,
            name: '大群',
            visibility: 'private',
            version: 1,
            members: {
              user: { owner: [ids[0]], admin: [], member: ids.slice(1) },
              app: { owner: [], admin: [], member: [] },
            },
          },
        ],
      })
    return send({ conversations: [], has_more: false })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const child = fork(
      fileURLToPath(import.meta.url),
      ['http://127.0.0.1:' + server.address().port, ids[0], group],
      { execArgv: ['--expose-gc'] },
    )
    const [code] = await once(child, 'exit')
    assert.equal(code, 0)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
