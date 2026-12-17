import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openNodeDatabase } from '../dist/hosts/desktop/database.js'
import assert from 'node:assert/strict'

const count = Number(process.argv[2] ?? 1000000)
assert.ok(Number.isSafeInteger(count) && count >= 1000 && count <= 10000000)
const folder = mkdtempSync(join(tmpdir(), 'sdk-history-')),
  key = '0'.repeat(64)
const db = openNodeDatabase(folder, key)
try {
  db.exec(readFileSync('core/src/store/migrations/001_base.sql', 'utf8'))
  const head = performance.now()
  for (let base = 0; base < count; base += 10000) {
    db.rows(
      'WITH RECURSIVE n(s) AS (VALUES(?) UNION ALL SELECT s+1 FROM n WHERE s<?) ' +
        "INSERT INTO messages(id,conversation_id,seq,sender_type,client_message_id,data,created) SELECT randomblob(16),zeroblob(16),s,'user',CAST(s AS TEXT),json_object('seq',s,'body',json_object('type','text','content',hex(zeroblob(64)))),s FROM n",
      [base + 1, Math.min(base + 10000, count)],
    )
  }
  const elapsed = performance.now() - head
  const query =
    'SELECT local_id,data,status,error,seq FROM messages WHERE conversation_id=? AND seq<? ORDER BY seq DESC LIMIT ?'
  const args = [new Uint8Array(16), count + 1, 30]
  const plan = db
    .rows('EXPLAIN QUERY PLAN ' + query, args)
    .map((r) => r.detail)
    .join('; ')
  assert.match(plan, /SEARCH messages USING INDEX/)
  const durations = []
  for (let i = 0; i < 200; i++) {
    args[1] = count + 1 - ((i * 7919) % (count - 30))
    const start = performance.now(),
      rows = db.rows(query, args)
    durations.push(performance.now() - start)
    assert.equal(rows.length, 30)
    assert.equal(rows[0].seq, args[1] - 1)
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  console.log(
    JSON.stringify({
      记录数: count,
      造数耗时毫秒: Math.round(elapsed),
      数据库字节: statSync(join(folder, key, 'client.db')).size,
      查询次数: 200,
      每页条数: 30,
      查询P95毫秒: durations.sort((a, b) => a - b)[189],
      执行计划: plan,
    }),
  )
} finally {
  db.close()
  rmSync(folder, { recursive: true })
}
