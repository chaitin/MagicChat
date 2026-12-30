import { withMeetingMedia } from './meeting-media.js'
import type { Host } from '../typescript/index.js'
import { webSpeech } from './web/speech.js'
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
export { createWebPreferences } from './web/preferences.js'
export type { Server, Login, AuthUser, AppInfo, WebIdentity, WebAuthorize } from './auth/index.js'
export type { WebClient } from './web/client.js'
export type { SpeechStream, SpeechHandlers } from '../typescript/portable/speech.js'
// 同源 Cookie 只有一个登录身份。让登录与运行中的 Worker 在所有标签页互斥。
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  return navigator.locks.request('magicchat:cookie', { ifAvailable: true }, (lock) => {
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

function spawn(workerURL?: URL) {
  return new Worker(workerURL ?? new URL('./web-worker.js', import.meta.url), { type: 'module' })
}

/** 认证与账号引擎共用一个模块 Worker；只有创建客户端才打开账号库。 */
export function createWebRuntime(server: Server, workerURL?: URL) {
  return runtime(server, workerURL, false)
}

function runtime(server: Server, workerURL: URL | undefined, singleUse: boolean) {
  if (new URL(server.serverUrl).origin !== location.origin) throw new AuthError('same_origin_required')
  let current: Worker | undefined
  const pending = new Set<() => void>()
  function discard(instance: Worker) {
    if (current !== instance) return
    current = undefined
    instance.terminate()
    for (const fail of pending) fail()
  }
  let busy = false
  function worker() {
    if (!current) {
      const instance = spawn(workerURL)
      current = instance
      instance.addEventListener('error', () => discard(instance))
    }
    return current
  }
  type Auth = ReturnType<typeof createAuth>
  type Method = Exclude<keyof Auth, 'loginWithThirdParty'> | 'workspaceIdentity'
  function request<T>(method: Method, input?: unknown, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new AuthError('cancelled'))
      const instance = worker()
      const { port1, port2 } = new MessageChannel()
      function cleanup() {
        port1.close()
        pending.delete(failed)
        signal?.removeEventListener('abort', cancel)
      }
      function failed() {
        cleanup()
        reject(new AuthError('worker_failure'))
      }
      function cancel() {
        port1.postMessage('cancel')
        cleanup()
        reject(new AuthError('cancelled'))
      }
      port1.onmessage = ({ data }) => {
        cleanup()
        if (data.error) reject(new AuthError(data.error, data.retryAfterSeconds))
        else resolve(data.value)
      }
      pending.add(failed)
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        instance.postMessage({ server, method, input }, [port2])
      } catch {
        failed()
      }
    })
  }
  const auth: Omit<Auth, 'loginWithThirdParty'> & {
    workspaceIdentity(signal?: AbortSignal): ReturnType<Auth['restore']>
  } = {
    getInfo: (signal) => request('getInfo', undefined, signal),
    login: (credentials, signal) => request('login', credentials, signal),
    requestEmailCode: (email, signal) => request('requestEmailCode', email, signal),
    restore: (signal) => request('restore', undefined, signal),
    workspaceIdentity: (signal) => request('workspaceIdentity', undefined, signal),
  }
  const host: Host = (target, receive) => {
    if (busy) return Promise.reject(new AuthError('account_busy'))
    const instance = worker()
    busy = true
    if (
      target.serverId !== server.serverId ||
      target.serverUrl !== new URL(server.serverUrl).href.replace(/\/+$/, '')
    ) {
      busy = false
      if (singleUse) discard(instance)
      return Promise.reject(new AuthError('account_mismatch'))
    }
    return connectWorker(instance, auth.workspaceIdentity, (fatal) => {
      busy = false
      if (fatal || singleUse) discard(instance)
    })(target, receive)
  }
  // 独立工作区只做认证，进入聊天后再加载账号客户端和浏览器专用能力。
  async function createClient(userId: string, options: { online?: boolean } = {}) {
    const { createWebClient } = await import('./web/client.js')
    return createWebClient({ ...server, userId }, host, options.online ?? true)
  }
  return { auth, host, createClient }
}

export function webHost(workerURL?: URL): Host {
  return withMeetingMedia(webTransport(workerURL))
}
function webTransport(workerURL?: URL): Host {
  return (target, receive) =>
    runtime({ serverId: target.serverId, serverUrl: target.serverUrl }, workerURL, true).host(target, receive)
}

function connectWorker(
  worker: Worker,
  identify: Parameters<typeof webSpeech>[1],
  release: (fatal: boolean) => void,
): Host {
  return (target, receive) =>
    new Promise((resolve, reject) => {
      if (new URL(target.serverUrl).origin !== location.origin) {
        release(true)
        reject(new Error('same_origin_required'))
        return
      }
      function detach(fatal: boolean) {
        worker.onmessage = null
        worker.onerror = null
        release(fatal)
      }
      let stopping: Promise<void> | undefined, finish: (() => void) | undefined
      function fail(code: string) {
        receive({ t: 'fatal', error: code })
        detach(true)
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
          detach(false)
          return
        }
        if (data.t === 'ready') {
          resolve({
            speech: webSpeech(target, identify),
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
