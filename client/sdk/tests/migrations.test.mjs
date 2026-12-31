import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group, message } from './fixture.mjs'

import { DatabaseSync, backup } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

test('v8 UI icons join existing attachment references, including forwarded and confirmed rows', async (t) => {
  const { start, directory } = await fixture(t, () => undefined)
  const first = await start(false)
  await first.close()
  const dbFile = join(directory, readdirSync(directory)[0], 'client.db')
  const old = new DatabaseSync(':memory:')
  for (const name of readdirSync('core/src/store/migrations')
    .filter((name) => /^00[1-8]_.*\.sql$/.test(name))
    .sort())
    old.exec(readFileSync('core/src/store/migrations/' + name, 'utf8'))
  const image = uid(),
    icon = uid(),
    shared = uid(),
    confirmed = uid()
  const ui = (iconId) => ({
    type: 'ui',
    version: 1,
    blocks: [
      { type: 'image', file_id: image, alt: '图', width: 1, height: 1 },
      { type: 'link', title: '入口', url: 'https://example.com', icon_file_id: iconId },
    ],
  })
  const insert = old.prepare(
    "INSERT INTO messages(conversation_id,seq,sender_type,data,created,status) VALUES(?,?,'app',?,0,?)",
  )
  insert.run(Buffer.alloc(16, 1), 1, JSON.stringify({ body: ui(icon) }), 0)
  insert.run(
    Buffer.alloc(16, 1),
    2,
    JSON.stringify({ body: { type: 'forward_bundle', items: [{ body: ui(shared) }] } }),
    0,
  )
  insert.run(Buffer.alloc(16, 1), 3, JSON.stringify({ body: ui(shared) }), 0)
  insert.run(
    Buffer.alloc(16, 1),
    null,
    JSON.stringify({ body: { type: 'text', content: '待确认' } }),
    1,
  )
  assert.equal(
    old.prepare('SELECT count(*) AS n FROM attachment_refs WHERE file_id=?').get(icon).n,
    0,
  )
  await backup(old, dbFile)
  old.close()
  const upgraded = await start(false)
  await upgraded.close()
  const db = new DatabaseSync(dbFile)
  try {
    const refs = (id) =>
      db
        .prepare('SELECT live FROM attachment_refs WHERE file_id=? ORDER BY message_row')
        .all(id)
        .map((r) => r.live)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 9)
    assert.deepEqual(refs(icon), [1])
    assert.deepEqual(refs(shared), [1, 1])
    db.exec('UPDATE messages SET revoked=1 WHERE seq=2')
    assert.deepEqual(refs(shared), [0, 1])
    db.exec('DELETE FROM messages WHERE seq=3')
    assert.deepEqual(refs(shared), [0, 0])
    db.prepare('UPDATE messages SET data=?,seq=4,status=0 WHERE seq IS NULL').run(
      JSON.stringify({ body: ui(confirmed) }),
    )
    assert.deepEqual(refs(confirmed), [1])
    db.prepare(
      "INSERT INTO messages(conversation_id,seq,sender_type,data,created) VALUES(?,5,'app',?,0)",
    ).run(Buffer.alloc(16, 1), JSON.stringify({ body: ui(uid()) }))
    assert.equal(refs(image).filter((live) => live === 1).length, 3)
    db.exec('UPDATE messages SET revoked=1')
    assert.ok(refs(image).every((live) => live === 0))
  } finally {
    db.close()
  }
})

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
  old
    .prepare('INSERT INTO drafts VALUES(?,?,0)')
    .run(toBlob(g.id), JSON.stringify({ text: '草稿' }))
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

test('v5 UI cache upgrades offline, backfills public content and maintains search triggers', async (t) => {
  const { start, directory } = await fixture(t, () => undefined)
  const first = await start(false)
  await first.close()
  const dbFile = join(directory, readdirSync(directory)[0], 'client.db')
  const old = new DatabaseSync(':memory:')
  for (const file of [
    '001_base',
    '002_attachments',
    '003_contacts',
    '004_read_and_search',
    '005_avatars',
  ])
    old.exec(readFileSync('core/src/store/migrations/' + file + '.sql', 'utf8'))
  const toBlob = (s) => Buffer.from(s.replaceAll('-', ''), 'hex')
  const g = group({ last_message_seq: 6 })
  old.prepare('INSERT INTO conversations(id,data) VALUES(?,?)').run(toBlob(g.id), JSON.stringify(g))
  old
    .prepare('INSERT INTO drafts VALUES(?,?,0)')
    .run(toBlob(g.id), JSON.stringify({ text: '保留草稿' }))
  const rows = [1, 2, 3, 4, 5, 6].map((seq) => message(g.id, seq))
  rows[0].body = { type: 'ui', version: 1, blocks: [{ type: 'text', text: 'uniqueneedle' }] }
  rows[1].body = {
    type: 'ui',
    version: 1,
    blocks: [
      {
        type: 'row',
        items: [
          {
            type: 'choice',
            title: 'publictitle',
            selection: 'single',
            options: [
              { id: 'privateid', label: 'publiclabel' },
              { id: 'b', label: 'Other' },
            ],
          },
          { type: 'button', title: '入口', url: 'https://example.com' },
        ],
      },
    ],
  }
  rows[1].choice = { my_option_ids: ['privateid'] }
  rows[2].body = { type: 'ui', version: 1, blocks: [{ type: 'text', text: 'revokedneedle' }] }
  rows[3].body = { type: 'ui', version: 1, blocks: [{ type: 'text', text: 'pendingneedle' }] }
  rows[4].body = { type: 'text', content: 'ordinaryneedle' }
  rows[5].body = { type: 'ui', version: 2, blocks: [{ type: 'text', text: 'futureneedle' }] }
  const insert = old.prepare(
    "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created,revoked,status) VALUES(?,?,?,'app',?,0,?,?)",
  )
  rows.forEach((m, i) =>
    insert.run(
      toBlob(m.id),
      toBlob(g.id),
      i === 3 ? null : m.seq,
      JSON.stringify(m),
      Number(i === 2),
      Number(i === 3),
    ),
  )
  assert.equal(
    old.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id)).search_text,
    '',
  )
  await backup(old, dbFile)
  old.close()
  const c = await start(false)
  for (const [keyword, expected] of [
    ['uniqueneedle', rows[0].id],
    ['publictitle', rows[1].id],
    ['publiclabel', rows[1].id],
    ['ordinaryneedle', rows[4].id],
  ])
    assert.deepEqual(
      (await c.messages.search({ keyword })).items.map((m) => m.id),
      [expected],
      keyword,
    )
  for (const keyword of ['privateid', 'revokedneedle', 'pendingneedle', 'futureneedle'])
    assert.deepEqual((await c.messages.search({ keyword })).items, [], keyword)
  assert.deepEqual((await c.messages.get(rows[0].id)).body, rows[0].body)
  assert.equal((await c.drafts.get(g.id)).text, '保留草稿')
  await c.close()
  const upgraded = new DatabaseSync(dbFile)
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 9)
    rows[0].body.blocks[0].text = 'updatedneedle'
    upgraded
      .prepare('UPDATE messages SET data=? WHERE id=?')
      .run(JSON.stringify(rows[0]), toBlob(rows[0].id))
    assert.equal(
      upgraded.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id))
        .search_text,
      'updatedneedle',
    )
    upgraded.prepare('UPDATE messages SET revoked=1 WHERE id=?').run(toBlob(rows[0].id))
    assert.equal(
      upgraded.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id))
        .search_text,
      null,
    )
  } finally {
    upgraded.close()
  }
})

test('v7 migration backfills UI forward envelopes and keeps public projections current', async (t) => {
  const { start, directory } = await fixture(t, () => undefined)
  const first = await start(false)
  await first.close()
  const dbFile = join(directory, readdirSync(directory)[0], 'client.db')
  const old = new DatabaseSync(':memory:')
  for (const file of [
    '001_base',
    '002_attachments',
    '003_contacts',
    '004_read_and_search',
    '005_avatars',
    '006_stickers',
    '007_sticker_variants',
  ])
    old.exec(readFileSync('core/src/store/migrations/' + file + '.sql', 'utf8'))
  const toBlob = (s) => Buffer.from(s.replaceAll('-', ''), 'hex')
  const g = group({ last_message_seq: 5 })
  old.prepare('INSERT INTO conversations(id,data) VALUES(?,?)').run(toBlob(g.id), JSON.stringify(g))
  const rows = [1, 2, 3, 4, 5].map((seq) => message(g.id, seq))
  const ui = {
    type: 'ui',
    version: 1,
    blocks: [
      { type: 'text', text: 'uniqueforwardneedle' },
      {
        type: 'row',
        items: [
          {
            type: 'choice',
            title: 'questionneedle',
            selection: 'single',
            options: [
              { id: 'secretoptionid', label: 'labelneedle' },
              { id: 'b', label: 'Other' },
            ],
          },
          { type: 'button', title: 'buttonneedle', url: 'https://example.com/urlneedle' },
        ],
      },
    ],
  }
  const item = (body) => ({
    body,
    sender_name: 'Source',
    sender_type: 'app',
    sent_at: rows[0].created_at,
    summary: 'summarysecret',
  })
  const wrap = (body) => ({ type: 'forward_bundle', item_count: 1, items: [item(body)] })
  rows[0].body = wrap(ui)
  rows[0].body.items[0].choice = { my_option_ids: ['secretanswer'] }
  rows[1].body = {
    type: 'forward_bundle',
    item_count: 2,
    items: [item(wrap(ui)), item({ type: 'text', content: 'ordinaryforwardneedle' })],
  }
  rows[2].body = wrap({
    type: 'ui',
    version: 1,
    blocks: [{ type: 'text', text: 'revokedforwardneedle' }],
  })
  rows[3].body = wrap({
    type: 'ui',
    version: 1,
    blocks: [{ type: 'text', text: 'pendingforwardneedle' }],
  })
  rows[4].body = wrap({
    type: 'ui',
    version: 2,
    blocks: [{ type: 'text', text: 'futureforwardneedle' }],
  })
  const insert = old.prepare(
    "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created,revoked,status) VALUES(?,?,?,'user',?,0,?,?)",
  )
  rows.forEach((m, i) =>
    insert.run(
      toBlob(m.id),
      toBlob(g.id),
      i === 3 ? null : m.seq,
      JSON.stringify(m),
      Number(i === 2),
      Number(i === 3),
    ),
  )
  assert.equal(
    old.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id)).search_text,
    '',
  )
  await backup(old, dbFile)
  old.close()
  const c = await start(false)
  for (const keyword of [
    'uniqueforwardneedle',
    'questionneedle',
    'labelneedle',
    'buttonneedle',
    'urlneedle',
  ])
    assert.deepEqual(
      (await c.messages.search({ keyword })).items.map((m) => m.id).sort(),
      [rows[0].id, rows[1].id].sort(),
      keyword,
    )
  assert.deepEqual(
    (await c.messages.search({ keyword: 'ordinaryforwardneedle' })).items.map((m) => m.id),
    [rows[1].id],
  )
  for (const keyword of [
    'secretoptionid',
    'secretanswer',
    'summarysecret',
    'revokedforwardneedle',
    'pendingforwardneedle',
    'futureforwardneedle',
  ])
    assert.deepEqual((await c.messages.search({ keyword })).items, [], keyword)
  await c.close()
  const upgraded = new DatabaseSync(dbFile)
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 9)
    rows[0].body.items[0].body.blocks[0].text = 'updatedforwardneedle'
    upgraded
      .prepare('UPDATE messages SET data=? WHERE id=?')
      .run(JSON.stringify(rows[0]), toBlob(rows[0].id))
    assert.match(
      upgraded.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id))
        .search_text,
      /updatedforwardneedle/,
    )
    upgraded.prepare('UPDATE messages SET revoked=1 WHERE id=?').run(toBlob(rows[0].id))
    assert.equal(
      upgraded.prepare('SELECT search_text FROM messages WHERE id=?').get(toBlob(rows[0].id))
        .search_text,
      null,
    )
  } finally {
    upgraded.close()
  }
})
