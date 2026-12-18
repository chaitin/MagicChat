import type initSQLite from '@sqlite.org/sqlite-wasm'
import type { Frame, Target } from './runtime.js'
import { createAuth, AuthError, type Server } from './web.js'
import { getIdentity } from './auth/index.js'

let auth: ReturnType<typeof createAuth> | undefined
type AuthRequest = {
  server: Server
  method: 'getInfo' | 'restore' | 'workspaceIdentity' | 'requestEmailCode' | 'login'
  input: string | Parameters<ReturnType<typeof createAuth>['login']>[0]
}
async function authenticate({server, method, input}: AuthRequest, port: MessagePort) {
  const controller = new AbortController()
  port.onmessage = () => controller.abort()
  const signal = controller.signal
  try {
    if (new URL(server.serverUrl).origin !== location.origin) throw new AuthError('same_origin_required')
    const api = auth ??= createAuth(server)
    let value
    switch (method) {
      case 'getInfo': value = await api.getInfo(signal); break
      case 'restore': value = await api.restore(signal); break
      // 只读工作区不打开账号数据库，也不与主窗口争用登录锁。
      case 'workspaceIdentity': value = await getIdentity(server, undefined, signal); break
      case 'requestEmailCode': value = await api.requestEmailCode(input as string, signal); break
      case 'login':
        if (typeof input === 'string') throw new AuthError('invalid_arguments')
        value = await api.login(input, signal)
        break
      default: throw new AuthError('invalid_arguments')
    }
    port.postMessage({value})
  } catch (error) {
    port.postMessage(error instanceof AuthError
      ? {error:error.code, retryAfterSeconds:error.retryAfterSeconds}
      : {error:'auth_failed'})
  } finally {
    port.close()
  }
}

const send = (frame: Frame) => postMessage(frame)
async function open(target: Target) {
  const [{ accountKey, runEngine }, { network }, { webFiles }] = await Promise.all([
    import('./runtime.js'), import('./common/network.js'), import('./web/files.js'),
  ])
  const key = await accountKey(target)
  await navigator.locks.request('magicchat:cookie', { ifAvailable: true }, async (lock) => {
    if (!lock) {
      send({ t: 'fatal', error: 'account_busy' })
      return
    }
    const url = new URL('./sqlite/index.mjs', import.meta.url)
    const init: typeof initSQLite = (await import(url.href)).default
    const sqlite = await init()
    const pool = await sqlite.installOpfsSAHPoolVfs({
      directory: '/magicchat/' + key,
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
      input = (frame) => {
        if (frame.t === 'stop') {
          input = undefined
          engine.close()
          resolve()
          return
        }
        engine.input(frame)
      }
      send({ t: 'ready' })
    })
  })
  send({ t: 'closed' })
}
let input: ((frame: Frame) => void) | undefined
globalThis.onmessage = (event: MessageEvent) => {
  if (event.ports[0]) void authenticate(event.data, event.ports[0])
  else if (input) input(event.data)
  else void open(event.data).catch(() => send({ t: 'fatal', error: 'web_storage_unavailable' }))
}
