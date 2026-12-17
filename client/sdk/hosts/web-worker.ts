import type initSQLite from '@sqlite.org/sqlite-wasm'
import { accountKey, runEngine, type Frame, type Target } from './runtime.js'
import { network } from './common/network.js'
import { webFiles } from './web/files.js'

const send = (frame: Frame) => postMessage(frame)
async function open(target: Target) {
  const key = await accountKey(target)
  await navigator.locks.request('dianbao:cookie', { ifAvailable: true }, async (lock) => {
    if (!lock) {
      send({ t: 'fatal', error: 'account_busy' })
      return
    }
    const url = new URL('./sqlite/index.mjs', import.meta.url)
    const init: typeof initSQLite = (await import(url.href)).default
    const sqlite = await init()
    const pool = await sqlite.installOpfsSAHPoolVfs({
      directory: '/dianbao/' + key,
      preserveOnInitFailure: true,
    })
    const db = new pool.OpfsSAHPoolDb('/client.db')
    const response = await fetch(new URL('../core.wasm', import.meta.url))
    if (!response.ok) throw new Error('missing_core')
    const engine = await runEngine(
      await response.arrayBuffer(),
      {
        db: {
          exec: (sql) => {
            db.exec(sql)
          },
          rows: (sql, args) => db.exec(sql, { bind: args, rowMode: 'object', returnValue: 'resultRows' }),
          close: () => {
            db.close()
            pool.pauseVfs()
          },
        },
        ...network(target, {}, (endpoint) => new WebSocket(endpoint)),
        serverUrl: target.serverUrl,
        files: await webFiles(key),
      },
      send,
    )
    await new Promise<void>((resolve) => {
      globalThis.onmessage = (event: MessageEvent<Frame>) => {
        if (event.data.t === 'stop') {
          engine.close()
          resolve()
          return
        }
        engine.input(event.data)
      }
      send({ t: 'ready' })
    })
  })
  send({ t: 'closed' })
}
globalThis.onmessage = (event: MessageEvent<Target>) => {
  void open(event.data).catch(() => send({ t: 'fatal', error: 'web_storage_unavailable' }))
}
