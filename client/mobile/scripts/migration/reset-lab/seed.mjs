import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createClient } from '../../../../sdk/dist/typescript/index.js'
import { runEngine } from '../../../../sdk/dist/hosts/runtime.js'
import { openNodeDatabase } from '../../../../sdk/dist/hosts/desktop/database.js'
import { uid, withFixture } from '../fixture.mjs'

const out = process.argv[2]
if (!out || process.argv.length !== 3) throw Error('仅接受构建暂存目录')
const key = 'a'.repeat(64)
const cid = uid(100)
const core = readFileSync(new URL('../../../../sdk/dist/core.wasm', import.meta.url))

await withFixture(async (source, root) => {
  const manifest = []
  function file(name, bytes) {
    const path = join(out, 'seed', name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes, { flag: 'wx' })
    manifest.push(name + ' ' + createHash('sha256').update(bytes).digest('hex'))
  }
  file('files/SQLite/magicchat-messages-v1.db', readFileSync(source.database))
  for (const [name, bytes] of Object.entries(source.files)) file('cache/magicchat-resources-v1/' + name, bytes)
  file('files/SQLite/magicchat-messages-v1.db.other', '相似文件名也必须保留')
  file('cache/unrelated/file.bin', '非业务缓存')
  const db = new DatabaseSync(join(root, 'RKStorage'))
  try {
    db.exec('PRAGMA user_version=1;CREATE TABLE catalystLocalStorage(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
    const put = db.prepare('INSERT INTO catalystLocalStorage VALUES(?,?)')
    for (const [name, value] of Object.entries({
      '@magicchat/account-index/v2': source.accountIndex,
      '@magicchat/auth-session/v1': 'sample',
      '@magicchat/account-migration/v2': 'sample',
      '@magicchat/push-revocations/v2': '[]',
      '@magicchat/resource-cache/v1': JSON.stringify(source.cacheIndex),
      '@magicchat/theme-preference/v1': 'dark',
      '@magicchat/sdk/auto-account/v1': key,
      ['@magicchat/sdk/recheck/v1/' + key]: '1',
      '@magicchat/servers/v1': JSON.stringify({customServers:source.servers.map(s=>({...s,name:'演练',isBuiltIn:false})),recentServerId:'mock2',selectedServerId:'mock1'}),
    })) {
      put.run(name, value)
      manifest.push(name + ' ' + createHash('sha256').update(value).digest('hex'))
    }
  } finally { db.close() }
  file('databases/RKStorage', readFileSync(join(root, 'RKStorage')))

  // 在全新的临时账号内通过真实 SDK 接受待发和草稿，既不打开旧应用，也不发送请求。
  const client = await createClient({serverId:'mock1',serverUrl:'https://mock1.invalid',userId:uid(1),online:false,
    host: async (_, receive) => {
      const engine = await runEngine(core, {db:openNodeDatabase(root,key),
        request(){throw Error('禁止联网')},openSocket(){throw Error('禁止建连')}}, receive)
      return {post:engine.input,close:engine.close}
    }})
  try {
    await client.start()
    await client.drafts.save(cid,{text:'新版草稿'})
    await client.messages.send({conversationId:cid,body:{type:'text',content:'新版待发'}})
    if ((await client.messages.pending()).length!==1) throw Error('样本受理失败')
  } finally {await client.close()}
  file('no_backup/magicchat/' + key + '/client.db', readFileSync(join(root,key,'client.db')))
  file('no_backup/magicchat/' + key + '/attachments/' + uid(503), '新版同名附件')
  writeFileSync(join(out, 'checks.txt'), manifest.join('\n'), {flag:'wx'})
})
