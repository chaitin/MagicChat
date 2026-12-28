import assert from 'node:assert/strict'
import { test } from 'node:test'
import { webDrafts } from '../dist/hosts/web/drafts.js'
import { createDraftSessions } from '../dist/typescript/draft-session.js'

const target = { serverId: 'web', serverUrl: 'https://example.test', userId: 'alice' }
const key = 'magicchat:client:conversation-drafts:v1:alice'
const clearKey = 'magicchat:draft-clear:alice:three'
const week = 7 * 86400000
const restore = (api) =>
  api.restore((raw) => (typeof raw?.text === 'string' && Number.isFinite(raw.updatedAt) ? raw : null), week)
const tick = () => new Promise((resolve) => setImmediate(resolve))

function environment(t) {
  const data = new Map()
  for (const [name, value] of Object.entries({
    location: { origin: target.serverUrl },
    window: new EventTarget(),
    localStorage: {
      getItem: (id) => data.get(id) ?? null,
      setItem: (id, value) => data.set(id, value),
      removeItem: (id) => data.delete(id),
    },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => (previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]))
  }
  const rows = {}
  const db = {
    list: async () => ({ ...rows }),
    save: async (id, value) => {
      rows[id] = value
    },
    clear: async (id) => {
      delete rows[id]
    },
  }
  function open(store = db, account = target) {
    let revision = 0
    const sessions = createDraftSessions(
      {
        ...store,
        async snapshot(id) {
          return rows[id] ? { body: rows[id], revision } : null
        },
        async saveVersion(id, value) {
          await store.save(id, value)
          return { revision: ++revision }
        },
      },
      () => assert.fail('不应重发'),
      new AbortController().signal,
    )
    const drafts = webDrafts(account, { ...store, ...sessions }, sessions)
    t.after(drafts.close)
    return drafts
  }
  return { data, rows, open, db }
}

test('按时间迁移旧草稿和清空标记，淘汰过期项，不修改其他账号', async (t) => {
  const { data, rows, open } = environment(t)
  const older = { text: '旧草稿', updatedAt: Date.now() - 1000 }
  const newer = { text: '新草稿', updatedAt: Date.now() }
  Object.assign(rows, {
    one: older,
    two: newer,
    three: older,
    four: { ...older, updatedAt: Date.now() - week - 1000 },
  })
  data.set(key, JSON.stringify({ version: 1, drafts: { one: newer, two: older } }))
  data.set(clearKey, '1')
  data.set(key + '2', '其他账号')
  const restored = await restore(open().api)
  assert.deepEqual({ ...restored }, { one: newer, two: newer })
  await tick()
  assert.deepEqual(rows, { one: newer, two: newer })
  assert.deepEqual([...data], [[key + '2', '其他账号']])
})

test('快速关页同步保存最后一次编辑，旧回执不清除新快照，重开后再确认', async (t) => {
  const { data, rows, open, db } = environment(t)
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const a = open({ ...db, save: (_, value) => (value.text === '一' ? first.promise : second.promise) })
  const editor = await a.api.open('one')
  editor.update({ text: '一', updatedAt: Date.now() - 1 })
  void editor.flush()
  await tick()
  const last = { text: '一二', updatedAt: Date.now() }
  editor.update(last)
  assert.equal(data.size, 0)
  window.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(JSON.parse(data.get(key)).drafts.one, last)
  first.resolve()
  await tick()
  assert.deepEqual(JSON.parse(data.get(key)).drafts.one, last)
  a.close()
  const other = open(db, { ...target, serverId: 'other' })
  assert.deepEqual({ ...(await restore(other.api)) }, {})
  other.close()
  assert.deepEqual({ ...(await restore(open().api)) }, { one: last })
  await tick()
  assert.deepEqual(rows.one, last)
  assert.equal(data.size, 0)
  second.resolve()
})

test('清除写入失败后仍能在重开时防止旧草稿复活', async (t) => {
  const { data, rows, open, db } = environment(t)
  rows.one = { text: '已发送', updatedAt: Date.now() - 50 }
  const a = open({
    ...db,
    clear: async () => {
      throw Error('storage')
    },
  })
  const editor = await a.api.open('one')
  editor.update(null)
  await assert.rejects(editor.flush(), /storage/)
  await tick()
  a.close()
  assert.ok(data.has(key))
  assert.deepEqual({ ...(await restore(open().api)) }, {})
  await tick()
  assert.equal(data.size, 0)
  assert.deepEqual(rows, {})
})

test('首次读取还没完成就输入并关页，同步备份已含最新文字', async (t) => {
  const { data, open } = environment(t)
  const { api } = open()
  const editor = api.bind('one'),
    value = { text: '立即退出', updatedAt: Date.now() }
  editor.update(value)
  window.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(JSON.parse(data.get(key)).drafts.one, value)
  await editor.close()
  assert.equal(data.has(key), false)
})

test('读库期间完成的新输入不会被旧备份回写覆盖', async (t) => {
  const { data, rows, open, db } = environment(t)
  data.set(
    key,
    JSON.stringify({ version: 1, drafts: { one: { text: '旧内容', updatedAt: Date.now() - 10 } } }),
  )
  const list = Promise.withResolvers()
  const { api } = open({ ...db, list: () => list.promise })
  const reading = restore(api)
  const edit = { text: '编辑中', updatedAt: Date.now() }
  const editor = api.bind('one')
  editor.update(edit)
  void editor.flush()
  await tick()
  list.resolve({})
  assert.deepEqual({ ...(await reading) }, { one: edit })
  assert.deepEqual(rows, { one: edit })
})
