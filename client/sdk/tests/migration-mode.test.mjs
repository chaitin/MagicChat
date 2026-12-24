import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createClient, createMigrationClient } from '../dist/typescript/index.js'
import { runEngine } from '../dist/hosts/runtime.js'
import { group, uid } from './fixture.mjs'

async function setup(t) {
  const raw = new DatabaseSync(':memory:'),
    target = { serverId: 'local', serverUrl: 'http://127.0.0.1', userId: uid() }
  const db = {
    exec: (sql) => raw.exec(sql),
    rows: (sql, params) => raw.prepare(sql).all(...params),
    close() {},
  }
  const room = group({ last_message_seq: 5, last_read_seq: 0 }),
    effects = []
  let engine,
    next = 1000
  const pending = new Map()
  const config = {
    ...target,
    host: async (_, receive) => {
      engine = await runEngine(
        readFileSync('dist/core.wasm'),
        {
          db,
          openSocket() {
            effects.push('connect')
            return () => {}
          },
          async request(r) {
            effects.push(r.path.split('?')[0])
            const data =
              r.path === '/me' ? { user: { id: target.userId } } : { conversations: [room], has_more: false }
            return JSON.stringify({ success: true, data })
          },
        },
        (frame) => {
          if (frame.t === 'reply' && pending.has(frame.id)) pending.get(frame.id)(frame)
          else receive(frame)
        },
      )
      return { post: engine.input, close: engine.close }
    },
  }
  const call = (op, args = {}) =>
    new Promise((resolve) => {
      const id = next++
      pending.set(id, resolve)
      engine.input({ t: 'call', id, op, args })
    })
  t.after(() => {
    engine?.close()
    raw.close()
  })
  return { config, call, effects, room }
}

test('迁移实例仅做身份查询和显式校准，越过 TS 外观提交业务帧也被内核拒绝', async (t) => {
  const { config, call, effects } = await setup(t)
  const client = await createMigrationClient({ ...config, online: true })
  await client.start()
  assert.deepEqual(effects, ['/me'])
  assert.equal(client.setOnline, undefined)
  for (const op of [
    'online',
    'device.lifecycle',
    'reconnect',
    'messages.send',
    'messages.retry',
    'read',
    'drafts.save',
    'messages.forward',
    'logout',
    'business.request',
    'attachments.clear',
    'new.unknown.method',
  ]) {
    assert.equal((await call(op, { foreground: true, online: true })).error, 'migration_restricted', op)
  }
  assert.equal((await call('start', config)).error, 'already_started')
  assert.deepEqual(effects, ['/me'])
  await client.close()
})

for (const local of ['待发', '草稿', '已读'])
  test('遇到已有' + local + '，阻断校准并保留普通实例的本地工作', async (t) => {
    const { config, effects, room } = await setup(t)
    const old = await createClient({ ...config, online: local === '已读' })
    await old.start()
    if (local === '已读') {
      await old.conversations.list()
      await old.setOnline(false)
      await old.conversations.markRead(room.id, 3)
    }
    if (local === '草稿') await old.drafts.save(room.id, { content: '保留' })
    if (local === '待发')
      await old.messages.send({ conversationId: room.id, body: { type: 'text', content: '保留' } })
    await old.close()
    effects.length = 0
    const migration = await createMigrationClient({ ...config, online: true })
    await assert.rejects(migration.start(), { code: 'migration_local_work' })
    await migration.close()
    const after = await createClient({ ...config, online: false })
    await after.start()
    if (local === '待发') assert.equal((await after.messages.pending()).length, 1)
    if (local === '草稿') assert.deepEqual(await after.drafts.get(room.id), { content: '保留' })
    if (local === '已读') assert.equal((await after.conversations.get(room.id)).readPending, true)
    await after.close()
    assert.deepEqual(effects, ['/me'])
  })
