export type Bind = string | number | null | Uint8Array
export type Row = Record<string, unknown>
export interface Database {
  exec(sql: string): void
  rows(sql: string, args: Bind[]): Row[]
  close(): void
}
export type Statement = [string, (string | number | null | { uuid: string })[]]

function bind(value: Statement[1][number]): Bind {
  if (value == null || typeof value !== 'object') return value
  const hex = value.uuid.replaceAll('-', '')
  if (!/^[a-f0-9]{32}$/i.test(hex)) throw new Error('无效的 UUID')
  return Uint8Array.from(hex.match(/../g)!, (byte) => Number.parseInt(byte, 16))
}

// 唯一的写入入口。一次 Host 请求内完成整笔事务，不等待任何网络回调。
export function runSQL(db: Database, statements: Statement[], write: boolean): Row[][] {
  if (write) db.exec('BEGIN IMMEDIATE')
  try {
    const result = statements.map(([sql, args]) =>
      db.rows(sql, args.map(bind)).map((row) => {
        for (const [k, v] of Object.entries(row)) {
          if (v instanceof Uint8Array && v.length === 16) {
            row[k] = Array.from(
              v,
              (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0'),
            ).join('')
          }
        }
        return row
      }),
    )
    if (write) db.exec('COMMIT')
    return result
  } catch (error) {
    if (write) db.exec('ROLLBACK')
    throw error
  }
}
