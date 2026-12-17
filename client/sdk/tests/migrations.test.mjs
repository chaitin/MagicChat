import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group } from './fixture.mjs'

import { DatabaseSync, backup } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

test('v3 账号升级后离线可查旧消息，保留草稿且不索引已撤回内容', async (t) => {
  const { start, directory } = await fixture(t, () => undefined)
  const first = await start(false)
  await first.close()
  const dbFile = join(directory, readdirSync(directory)[0], 'client.db')
  const g = group({ last_message_seq: 1200 }),
    id = uid(),
    toBlob = (s) => Buffer.from(s.replaceAll('-', ''), 'hex')
  // 独立旧库由 v3 原始脚本构造，使用夹具账号空间，不打开用户数据。
  const old = new DatabaseSync(':memory:')
  for (const file of ['001_base', '002_attachments', '003_contacts'])
    old.exec(readFileSync('core/src/store/migrations/' + file + '.sql', 'utf8'))
  old.prepare('INSERT INTO conversations(id,data) VALUES(?,?)').run(toBlob(g.id), JSON.stringify(g))
  old.prepare('INSERT INTO drafts VALUES(?,?,0)').run(toBlob(g.id), JSON.stringify({ text: '草稿' }))
  const insert = old.prepare(
    "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created,revoked) VALUES(?,?,?,'user',?,0,?)",
  )
  for (let seq = 1; seq <= 1200; seq++) {
    const msg = {
      id: seq === 1 ? id : uid(),
      conversation_id: g.id,
      seq,
      body: { type: 'text', content: seq === 1 || seq === 1200 ? '跨批次' : '普通消息' },
      created_at: '2026-12-16T01:00:00Z',
    }
    insert.run(toBlob(msg.id), toBlob(g.id), seq, JSON.stringify(msg), Number(seq === 1200))
  }
  await backup(old, dbFile)
  old.close()
  const c = await start(false)
  const hits = await c.messages.search({ keyword: '跨批次' })
  assert.deepEqual(
    hits.items.map((m) => m.id),
    [id],
  )
  assert.equal((await c.drafts.get(g.id)).text, '草稿')
  const controller = new AbortController()
  const pending = c.messages.search({ keyword: '空结果' }, { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { code: 'cancelled' })
})
