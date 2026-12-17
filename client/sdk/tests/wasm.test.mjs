import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runEngine } from '../dist/hosts/runtime.js'
import { openNodeDatabase } from '../dist/hosts/desktop/database.js'

test('Rust/WASM 驱动 SQLite，重建运行时后能从同一账号恢复草稿', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'im-core-'))
  t.after(() => rmSync(root, { recursive: true }))
  const id = crypto.randomUUID(),
    conversationId = crypto.randomUUID(),
    body = { content: '草稿' }
  for (const first of [true, false]) {
    const replies = []
    let done
    const engine = await runEngine(
      readFileSync('dist/core.wasm'),
      { db: openNodeDatabase(root, 'f'.repeat(64)) },
      (f) => {
        if (f.t === 'event') replies.push(f.name)
        else done(f)
      },
    )
    const call = async (op, args) => {
      const result = await new Promise((resolve) => {
        done = resolve
        engine.input({ t: 'call', op, args, id: 1 })
      })
      assert.equal(result.t, 'reply')
      assert.equal(result.error, undefined)
      return result.value
    }
    await call('start', { userId: id, online: false })
    if (first) {
      await call('drafts.save', { conversationId, body })
      assert.ok(replies.includes('draft.changed'))
    }
    assert.deepEqual(await call('drafts.get', { conversationId }), body)
    engine.close()
  }
})
