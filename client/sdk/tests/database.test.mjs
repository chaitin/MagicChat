import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openNodeDatabase } from '../dist/hosts/desktop/database.js'
import { runSQL } from '../dist/hosts/common/database.js'
import { spawnSync } from 'node:child_process'

test('两个独立进程不能同时写入同一账号，正常关闭和进程退出后均可重新打开', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'im-lock-'))
  t.after(() => rmSync(root, { recursive: true }))
  const code =
    "import {openNodeDatabase} from './dist/hosts/desktop/database.js'; openNodeDatabase(process.argv[1],'3'.repeat(64))"
  const child = () =>
    spawnSync(process.execPath, ['--input-type=module', '-e', code, root], { encoding: 'utf8' })
  const db = openNodeDatabase(root, '3'.repeat(64))
  try {
    assert.match(child().stderr, /account_busy/)
  } finally {
    db.close()
  }
  assert.equal(child().status, 0)
  assert.equal(child().status, 0)
})

test('批量写入中途失败会整体回滚，账号数据库物理隔离', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'im-db-'))
  const a = openNodeDatabase(root, '1'.repeat(64))
  const b = openNodeDatabase(root, '2'.repeat(64))
  t.after(() => {
    a.close()
    b.close()
    rmSync(root, { recursive: true })
  })
  a.exec('CREATE TABLE sample(id BLOB PRIMARY KEY)')
  const insert = ['INSERT INTO sample VALUES (?)', [{ uuid: crypto.randomUUID() }]]
  assert.throws(() => runSQL(a, [insert, insert], true), /UNIQUE/)
  assert.equal(a.rows('SELECT count(*) AS n FROM sample', [])[0].n, 0)
  runSQL(a, [insert], true)
  assert.equal(a.rows('SELECT length(id) AS n FROM sample', [])[0].n, 16)
  assert.throws(() => b.rows('SELECT * FROM sample', []), /no such table/)
})
