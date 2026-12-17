import type { Host, Channel } from '../typescript/index.js'
import type { WorkerOutput } from './common/frames.js'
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
import {
  accountKey,
  runEngine,
  type Core,
  type Target,
  type Frame,
  type Platform,
  type Row,
  type Bind,
} from './runtime.js'

// 移动端把启动后台执行环境的能力交给宿主，不假定主 JS 线程支持 WebAssembly。
export interface MobileBridge {
  open(target: Target, receive: (frame: Frame) => void): Promise<Channel>
}
export function mobileHost(bridge: MobileBridge): Host {
  return (target, receive) => bridge.open(target, receive)
}

/** Android Engine 和 Swift Engine 的 UTF-8 帧适配。凭据由原生宿主管理。 */
export interface NativeEngine {
  post(frame: string): void
  close(): void | Promise<void>
}
export function nativeMobileHost(
  open: (target: Target, emit: (frame: string) => void) => NativeEngine,
): Host {
  return (target, receive) =>
    new Promise((resolve, reject) => {
      let engine: NativeEngine
      let stopped = false
      let acknowledged: (() => void) | undefined
      let released: Promise<void> | undefined
      let closing: Promise<void> | undefined
      const close = () =>
        (closing ??= (async () => {
          stopped = true
          await engine.close()
          // 新引擎异步收尾。原生账号锁和最后一次凭据轮换都完成后才允许重开。
          await released
        })())
      engine = open(target, (raw) =>
        queueMicrotask(() => {
          let frame: WorkerOutput
          try {
            frame = JSON.parse(raw)
          } catch {
            frame = { t: 'fatal', error: 'bad_native_frame' }
          }
          if (frame.t === 'closed') {
            acknowledged?.()
            return
          }
          if (stopped) return
          if (frame.t === 'ready') {
            if (frame.value?.closeAck === true)
              released = new Promise<void>((done) => {
                acknowledged = done
              })
            resolve({ post: (request) => engine.post(JSON.stringify(request)), close })
          } else if (frame.t === 'fatal') {
            receive(frame)
            reject(new Error(frame.error ?? 'native_failure'))
            void close()
          } else receive(frame)
        }),
      )
    })
}

// 与 Expo SQLite 的同步子集兼容。仅在独立后台环境调用。
export interface MobileDatabase {
  execSync(sql: string): void
  getAllSync(sql: string, args: Bind[]): Row[]
  closeSync(): void
}
export interface MobileRuntime {
  device?: 'ios' | 'android'
  wasm: BufferSource | Core
  openDatabase(key: string): Promise<MobileDatabase>
  transport: Pick<Platform, 'request' | 'openSocket' | 'sendSocket' | 'clearSession' | 'dispose'>
  files?: Platform['files']
}
export async function runMobileEngine(
  target: Target,
  host: MobileRuntime,
  send: (frame: Frame) => void,
): Promise<Channel> {
  const key = await accountKey(target)
  const db = await host.openDatabase(key)
  try {
    db.execSync('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;')
    const runtime = await runEngine(
      host.wasm,
      {
        ...host.transport,
        device: host.device,
        serverUrl: target.serverUrl,
        files: host.files,
        db: {
          exec: (sql) => db.execSync(sql),
          rows: (sql, args) => db.getAllSync(sql, args),
          close: () => db.closeSync(),
        },
      },
      send,
    )
    return { post: runtime.input, close: runtime.close }
  } catch (error) {
    db.closeSync()
    throw error
  }
}
