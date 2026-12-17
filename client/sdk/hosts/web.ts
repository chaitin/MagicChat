import type { Host } from '../typescript/index.js'
import type { Frame } from './runtime.js'
import {
  authService,
  AuthError,
  getIdentity,
  userID,
  type Server,
  type Login,
  type WebAuthorize,
} from './auth/index.js'
export { AuthError } from './auth/index.js'
export type { Server, Login, AuthUser, AppInfo, WebIdentity, WebAuthorize } from './auth/index.js'
// 同源 Cookie 只有一个登录身份。让登录与运行中的 Worker 在所有标签页互斥。
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  return navigator.locks.request('dianbao:cookie', { ifAvailable: true }, (lock) => {
    if (!lock) throw new AuthError('account_busy')
    return fn()
  })
}
export function createAuth(input: Server) {
  if (new URL(input.serverUrl).origin !== location.origin) throw new AuthError('same_origin_required')
  const { server, getInfo, requestEmailCode, passwordOrCode, thirdParty } = authService(input, false)
  return {
    getInfo,
    requestEmailCode,
    login: (
      credentials: { email: string; password: string } | { email: string; code: string },
      signal?: AbortSignal,
    ) =>
      exclusive(async () => {
        const reply = await passwordOrCode(credentials, signal)
        const identity = await getIdentity(server, undefined, signal)
        if (userID(reply.user?.id) !== identity.userId) throw new AuthError('account_mismatch')
        return identity
      }),
    loginWithThirdParty: (provider: string, open: WebAuthorize, signal?: AbortSignal) =>
      exclusive(async () => {
        await thirdParty(provider, open, signal)
        return getIdentity(server, undefined, signal)
      }),
    restore: (signal?: AbortSignal) => exclusive(() => getIdentity(server, undefined, signal)),
  }
}
export async function login(input: Login, signal?: AbortSignal) {
  const { serverUrl, serverId, userId } = await createAuth(input).login(input, signal)
  return { serverUrl, serverId, userId }
}

// 使用同源 Cookie，不把访问凭证放进 WebSocket URL。
export function webHost(workerURL?: URL): Host {
  return (target, receive) =>
    new Promise((resolve, reject) => {
      if (new URL(target.serverUrl).origin !== location.origin) {
        reject(new Error('same_origin_required'))
        return
      }
      const worker = workerURL
        ? new Worker(workerURL, { type: 'module' })
        : new Worker(new URL('./web-worker.js', import.meta.url), { type: 'module' })
      let stopping: Promise<void> | undefined, finish: (() => void) | undefined
      function fail(code: string) {
        receive({ t: 'fatal', error: code })
        worker.terminate()
        finish?.()
        reject(new Error(code))
      }
      worker.onerror = () => fail('worker_failure')
      worker.onmessage = ({ data }: MessageEvent<Frame>) => {
        if (data.t === 'fatal') {
          fail(data.error ?? 'worker_failure')
          return
        }
        if (data.t === 'closed') {
          finish?.()
          worker.terminate()
          return
        }
        if (data.t === 'ready') {
          resolve({
            post: (frame) => worker.postMessage(frame),
            close: () =>
              (stopping ??= new Promise<void>((done) => {
                finish = done
                worker.postMessage({ t: 'stop' })
              })),
          })
        } else receive(data)
      }
      worker.postMessage(target)
    })
}
