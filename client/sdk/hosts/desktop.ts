import { withMeetingMedia } from './meeting-media.js'
import { Worker } from 'node:worker_threads'
export { createDesktopPreferences } from './desktop/preferences.js'
import { desktopSpeechSocket } from './desktop/speech.js'
import { applicationTransport, type ApplicationTransport } from './desktop/application.js'
export type { ApplicationRequest } from './desktop/application.js'
import { accountKey } from './runtime.js'
import type { WorkerOutput } from './common/frames.js'
import type { Host } from '../typescript/index.js'
import type { Credentials } from './common/network.js'
import { manage, type AccountOptions } from './desktop/accounts.js'
export type { SafeStorage, Account } from './desktop/account-store.js'
export { desktopResources, type ReadRange } from './desktop/resources.js'
export type { AccountOptions, ActiveAccount, SignIn } from './desktop/accounts.js'
export function createAccountManager(options: AccountOptions) {
  return manage(options, (credentials, attach) =>
    withMeetingMedia(openDesktop(credentials, attach)),
  )
}
export { login, createNativeAuth as createAuth, AuthError } from './auth/index.js'
export type {
  Session,
  NativeSession,
  Login,
  Server,
  NativeAuthorize,
  AuthUser,
  AppInfo,
  SignedIn,
} from './auth/index.js'
const owners = new Set<string>()
export function desktopHost(options: Credentials & { directory: string }): Host {
  return withMeetingMedia(openDesktop(options))
}
function openDesktop(
  options: Credentials & { directory: string },
  attach?: (send: ApplicationTransport) => void,
): Host {
  return async (target, receive) => {
    if (!options.session?.token) throw new Error('session_required')
    const key = await accountKey(target)
    if (owners.has(key)) throw new Error('account_busy')
    const worker = new Worker(new URL('./desktop-worker.js', import.meta.url), {
      workerData: {
        directory: options.directory,
        key,
        target,
        session: options.session,
        application: !!attach,
      },
      execArgv: [],
    })
    owners.add(key)
    return new Promise((resolve, reject) => {
      let stopping = false
      let finish: (() => void) | undefined
      let closing: Promise<void> | undefined
      let saveError = false
      const fail = (err?: Error | number) => {
        if (!stopping) {
          const code =
            err instanceof Error && err.message === 'account_busy'
              ? 'account_busy'
              : 'worker_failure'
          receive({ t: 'fatal', error: code })
          reject(new Error(code))
        }
      }
      worker.once('error', fail)
      worker.once('exit', () => {
        owners.delete(key)
        finish?.()
        fail()
      })
      worker.on('message', (frame: WorkerOutput) => {
        if (frame.t === 'session') {
          // 完成切换前等待旧实例最后一次轮换写入，不能把凭据发到业务订阅。
          void Promise.resolve()
            .then(() => options.onSession?.(frame.value))
            .then(
              () => worker.postMessage({ t: 'sessionSaved', id: frame.id }),
              () => {
                saveError = true
                worker.postMessage({ t: 'sessionSaved', id: frame.id, error: 'storage' })
              },
            )
          return
        }
        if (frame.t === 'closed') {
          if (frame.error) saveError = true
          finish?.()
          return
        }
        if (stopping) return
        if (frame.t === 'ready') {
          attach?.(applicationTransport(worker))
          resolve({
            speech: { open: () => desktopSpeechSocket(worker) },
            post: (msg) => worker.postMessage(msg),
            close: () =>
              (closing ??= (async () => {
                if (worker.threadId === -1) return
                stopping = true
                await new Promise<void>((done) => {
                  finish = done
                  worker.postMessage({ t: 'stop' })
                })
                await worker.terminate()
                if (saveError) throw new Error('storage')
              })()),
          })
        } else receive(frame)
      })
    })
  }
}
