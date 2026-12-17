import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from '../common/database.js'

export function lockAccount(directory: string, key: string) {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('无效的账号空间')
  const folder = join(directory, key)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // 单独持有 SQLite 的进程锁，崩溃时由系统回收；不占用业务数据库的写事务。
  const owner = new DatabaseSync(join(folder, 'owner.lock'))
  try {
    owner.exec('BEGIN EXCLUSIVE')
  } catch {
    owner.close()
    throw new Error('account_busy')
  }
  return { owner, folder }
}
export function openNodeDatabase(directory: string, key: string): Database {
  const { owner, folder } = lockAccount(directory, key)
  let db: DatabaseSync
  try {
    db = new DatabaseSync(join(folder, 'client.db'))
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON')
  } catch (error) {
    owner.close()
    throw error
  }
  return {
    exec: (sql) => db.exec(sql),
    rows: (sql, args) => db.prepare(sql).all(...args),
    close: () => {
      try {
        db.close()
      } finally {
        owner.close()
      }
    },
  }
}
