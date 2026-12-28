import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { runMobileEngine } from '../dist/hosts/mobile.js'

// 以单独的工作线程测试移动宿主协议，不将其等同于 Android / iOS 真机。
const wasm = await WebAssembly.instantiate(await readFile('dist/core.wasm'), {})
const client = await runMobileEngine(
  workerData,
  {
    wasm: wasm.instance.exports,
    openDatabase: async (key) => {
      if (key.length !== 64) throw new Error('账号标识无效')
      const db = new DatabaseSync(':memory:')
      return {
        execSync: (sql) => db.exec(sql),
        getAllSync: (sql, args) => db.prepare(sql).all(...args),
        closeSync: () => db.close(),
      }
    },
    transport: {
      request: async ({ path, body }) => {
        if (path === '/push/status')
          return JSON.stringify({ success: true, data: { owner: workerData.userId } })
        if (path !== '/v2/resolve/users') throw new Error('不支持的请求')
        return JSON.stringify({
          success: true,
          data: {
            users: body.items.map(({ id }) => ({ id, version: 1, name: '测试成员', online: false })),
            removed: [],
            deferred: [],
            unchanged: [],
          },
        })
      },
      openSocket: () => () => {},
    },
  },
  (frame) => parentPort.postMessage(frame),
)
parentPort.on('message', (frame) => client.post(frame))
parentPort.on('close', () => client.close())
