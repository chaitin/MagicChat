import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// 独立目录模拟 resources 下解包的 SDK，不允许从工作区回退解析依赖。
test('Electron 在应用资源目录加载 SDK 发行包、Worker、WASM 和 SQLite', (t) => {
  const sdk = fileURLToPath(new URL('../', import.meta.url))
  const requireDesktop = createRequire(new URL('../../desktop/package.json', import.meta.url))
  const root = mkdtempSync(join(tmpdir(), 'sdk-electron-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const resources = join(root, 'resources')
  const modules = join(resources, 'node_modules')
  const packageDir = join(modules, '@magicchat', 'client-sdk')
  mkdirSync(packageDir, { recursive: true })
  const [pack] = JSON.parse(
    execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', root], {
      cwd: sdk,
      encoding: 'utf8',
    }),
  )
  execFileSync('tar', ['xf', join(root, pack.filename), '-C', packageDir, '--strip-components=1'])
  cpSync(dirname(requireDesktop.resolve('ws/package.json')), join(modules, 'ws'), { recursive: true })
  const entry = join(resources, 'smoke.mjs')
  writeFileSync(
    entry,
    [
      "import {createClient,readMessageBody} from '@magicchat/client-sdk'",
      "import {desktopHost,createDesktopPreferences} from '@magicchat/client-sdk/desktop'",
      "import assert from 'node:assert/strict'",
      'assert.ok(process.versions.electron)',
      'const directory=process.cwd()',
      'const prefs=createDesktopPreferences(directory)',
      "await prefs.app.set('theme','dark')",
      "assert.equal(await prefs.app.get('theme'),'dark')",
      "const c=await createClient({serverId:'offline',serverUrl:'http://127.0.0.1',userId:crypto.randomUUID(),online:false,host:desktopHost({directory,session:{token:'fixture'}})})",
      "try { await c.start();assert.ok(c.speech.available);const row=await c.messages.send({conversationId:crypto.randomUUID(),body:{type:'text',content:'离线'}});assert.equal(readMessageBody(row.body).content,'离线') } finally { await c.close() }",
      "console.log('ok')",
    ].join('\n'),
  )
  const result = execFileSync(requireDesktop('electron'), [entry], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: '' },
  })
  assert.equal(result.trim(), 'ok')
})
