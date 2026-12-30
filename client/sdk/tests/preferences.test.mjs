import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPreferences } from '../dist/typescript/index.js'
import { createDesktopPreferences } from '../dist/hosts/desktop.js'
import { createWebPreferences } from '../dist/hosts/web.js'

test('浏览器原始字符串与同步入口都不能覆盖、读取或监听分区键', async (t) => {
  const data = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => data.set(k, v),
        removeItem: (k) => data.delete(k),
      },
    },
  })
  t.after(() => (previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window))
  const prefs = createWebPreferences()
  await prefs.account('a').set('draft', '内容')
  const [key] = data.keys()
  assert.throws(() => prefs.sync.getItem(key), /reserved_preference_key/)
  assert.throws(() => prefs.sync.setItem(key, '其他'), /reserved_preference_key/)
  assert.throws(() => prefs.sync.watch(key, () => {}), /reserved_preference_key/)
  await assert.rejects(prefs.strings.removeItem(key), /reserved_preference_key/)
  assert.equal(await prefs.account('a').get('draft'), '内容')
})

test('应用、服务器与账号偏好隔离，重开可恢复，存储键不能穿透目录', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-pref-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prefs = createDesktopPreferences(dir)
  await prefs.app.set('key', { dark: false })
  await prefs.account('a/b').set('key', null)
  await prefs.server('a/b').set('key', ['one', 2])
  const restored = createDesktopPreferences(dir)
  assert.deepEqual(await restored.app.get('key'), { dark: false })
  assert.deepEqual(await restored.server('a/b').get('key'), ['one', 2])
  assert.equal(await restored.account('a/b').get('key'), null)
  assert.equal(await restored.account('a').get('b/key'), undefined)
  await restored.account('a/b').remove('key')
  assert.equal(await restored.account('a/b').get('key'), undefined)
  await assert.rejects(restored.app.set('key', Infinity))
  assert.deepEqual(await prefs.app.get('key'), { dark: false })
})

test('同键顺序读写，前一笔失败不阻塞后续，原有字符串偏好不改变编码', async () => {
  const data = new Map([['theme', 'dark']])
  const pending = Promise.withResolvers()
  let first = true
  const prefs = createPreferences({
    getItem: (k) => data.get(k) ?? null,
    removeItem: (k) => data.delete(k),
    async setItem(k, v) {
      if (first) {
        first = false
        await pending.promise
        throw Error('storage')
      }
      data.set(k, v)
    },
  })
  const failed = prefs.app.set('value', 1)
  const second = prefs.app.set('value', 2)
  const reading = prefs.app.get('value')
  assert.equal(await prefs.strings.getItem('theme'), 'dark')
  await prefs.strings.setItem('theme', 'light')
  assert.equal(data.get('theme'), 'light')
  pending.resolve()
  await assert.rejects(failed, /storage/)
  await second
  assert.equal(await reading, 2)
})
