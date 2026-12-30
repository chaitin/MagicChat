import { withMeetingMedia } from './meeting-media.js'
import { integrationNetwork, integrationError } from './integration-network.js'
import type { IntegrationTransport } from './integrations.js'
import type { Host, Channel } from '../typescript/index.js'
export { createPreferences } from '../typescript/portable/preferences.js'
import type { WorkerOutput } from './common/frames.js'
import { manage, publicAccount, type Account } from './common/accounts.js'
import { AuthError, serverTarget, userID, type Server } from './auth/index.js'
import type { AttachmentOptions } from '../typescript/index.js'
export type { Account, ActiveAccount, SignIn } from './common/accounts.js'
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
  return withMeetingMedia((target, receive) => bridge.open(target, receive))
}

/** Android Engine 和 Swift Engine 的 UTF-8 帧适配。凭据由原生宿主管理。 */
export interface NativeEngine {
  post(frame: string): void
  close(): void | Promise<void>
}

/** 对应原生 AccountStore 和 Engine；仅首次登录传递会话，恢复与轮换均不回传凭据。 */
export interface NativeAccountBridge {
  pkce?: () => Promise<{ verifier: string; challenge: string }>
  speechFactory?(target: Target): (() => import('../typescript/index.js').SpeechSocket) | undefined
  accountKey(target: Target): Promise<string>
  listAccounts(): Promise<string>
  loadAccount(key: string): Promise<string | null>
  saveAccount(key: string, metadata: string): Promise<void>
  removeAccount(key: string, forgetSession: boolean): Promise<void>
  logoutSaved?(key: string, lastUsedAt: number): Promise<boolean>
  openEngine(
    target: Target,
    sessionJSON: string | null,
    emit: (frame: string) => void,
  ): NativeEngine
}
export type AccountOptions = {
  bridge: NativeAccountBridge
  attachments?: AttachmentOptions
}

export function createAccountManager({ bridge, attachments }: AccountOptions) {
  function check(server: Server) {
    const target = serverTarget(server)
    if (!target.serverUrl.startsWith('https://') || /[\r\n]/.test(target.serverId))
      throw new AuthError('invalid_server')
  }
  async function keyOf(input: Target) {
    check(input)
    const target = { ...serverTarget(input), userId: userID(input.userId) }
    const key = await bridge.accountKey(target)
    if (!/^[0-9a-f]{64}$/.test(key)) throw new AuthError('invalid_account')
    return key
  }
  async function validate(row: Account, key: string) {
    if (
      !row?.user ||
      row.key !== key ||
      row.user.id !== row.userId ||
      !Number.isSafeInteger(row.lastUsedAt) ||
      (await keyOf(row)) !== key
    )
      throw new AuthError('account_mismatch')
    const account = publicAccount(row)
    if (Object.values(account.user).some((value) => typeof value !== 'string'))
      throw new AuthError('account_mismatch')
    return account
  }
  async function list() {
    let rows: Account[]
    try {
      rows = JSON.parse(await bridge.listAccounts())
    } catch {
      throw new AuthError('storage')
    }
    if (!Array.isArray(rows)) throw new AuthError('storage')
    const accounts: Account[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!row || seen.has(row.key)) continue
      try {
        accounts.push(await validate(row, row.key))
        seen.add(row.key)
      } catch (error) {
        if (!(error instanceof AuthError)) throw error
      }
    }
    return accounts.sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.key.localeCompare(b.key))
  }
  // 冷启动已知授权账号键时直接读取该条，不能因其他账号损坏或列表缺项而选错人。
  async function getSavedAccount(key: string): Promise<Account | null> {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new AuthError('invalid_account')
    let row: Account | null
    try {
      const raw = await bridge.loadAccount(key)
      row = raw === null ? null : JSON.parse(raw)
    } catch {
      throw new AuthError('storage')
    }
    return row === null ? null : validate(row, key)
  }
  const manager = manage<Account>(
    {
      nativeVault: true,
      check,
      list,
      async create(result) {
        return publicAccount({
          ...result,
          key: await keyOf(result),
          lastUsedAt: Date.now(),
        })
      },
      async load(key) {
        const row = await getSavedAccount(key)
        if (!row) throw new AuthError('account_not_found')
        return row
      },
      save: (account) => bridge.saveAccount(account.key, JSON.stringify(publicAccount(account))),
      remove: (key) => bridge.removeAccount(key, false),
      forget: (key) => bridge.removeAccount(key, true),
      logoutSaved:
        bridge.logoutSaved &&
        (async ({ key, lastUsedAt }) => {
          try {
            const revoked = await bridge.logoutSaved!(key, lastUsedAt)
            if (typeof revoked !== 'boolean' || (await getSavedAccount(key)))
              throw new AuthError('storage')
            return revoked
          } catch {
            throw new AuthError('local_logout_unconfirmed')
          }
        }),
      host: (_, initial) => async (target, receive) => {
        const channel = await nativeMobileHost(
          (account, emit) =>
            bridge.openEngine(account, initial ? JSON.stringify(initial) : null, emit),
          (operation, signal) =>
            operation.action === 'pkce' && bridge.pkce
              ? bridge.pkce()
              : integrationNetwork(operation, signal),
        )(target, receive)
        const open = bridge.speechFactory?.(target)
        return open ? { ...channel, speech: { open } } : channel
      },
    },
    attachments,
  )
  return { ...manager, getSavedAccount }
}
export function nativeMobileHost(
  open: (target: Target, emit: (frame: string) => void) => NativeEngine,
  integration: IntegrationTransport = integrationNetwork,
): Host {
  return withMeetingMedia(nativeTransport(open, integration))
}
function nativeTransport(
  open: (target: Target, emit: (frame: string) => void) => NativeEngine,
  integration: IntegrationTransport,
): Host {
  return (target, receive) =>
    new Promise((resolve, reject) => {
      const integrationAbort = new AbortController()
      let engine: NativeEngine
      let stopped = false
      let acknowledged: (() => void) | undefined
      let released: Promise<void> | undefined
      let closing: Promise<void> | undefined
      const close = () =>
        (closing ??= (async () => {
          stopped = true
          // 关闭调用完成与原生锁释放回执缺一不可。超时拒绝交接，不伪造解锁成功。
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              Promise.all([engine.close(), released]),
              new Promise<never>((_, fail) => {
                timer = setTimeout(() => fail(new Error('sdk_close_unconfirmed')), 35000)
              }),
            ])
          } catch {
            // 原生关闭调用本身失败也无法确认已释放。不能把平台异常原文带回调用方。
            throw new Error('sdk_close_unconfirmed')
          } finally {
            clearTimeout(timer)
          }
        })())
      engine = open(target, (raw) =>
        queueMicrotask(() => {
          let frame:
            | WorkerOutput
            | {
                t: 'io'
                op: 'integration' | 'meeting_media'
                id: number
                args: import('./common/protocol.js').IntegrationOperation
              }
          try {
            frame = JSON.parse(raw)
          } catch {
            frame = { t: 'fatal', error: 'bad_native_frame' }
          }
          if (frame.t === 'io' && frame.op === 'meeting_media') {
            receive(frame as Frame)
            return
          }
          if (frame.t === 'io') {
            if (stopped) return
            void integration(frame.args, integrationAbort.signal).then(
              (value) => {
                if (!stopped) engine.post(JSON.stringify({ t: 'done', id: frame.id, value }))
              },
              (error) => {
                if (!stopped)
                  engine.post(
                    JSON.stringify({
                      t: 'done',
                      id: frame.id,
                      error: integrationError(error),
                    }),
                  )
              },
            )
            return
          }
          if (frame.t === 'closed') {
            acknowledged?.()
            if (!stopped) {
              stopped = true
              receive({ t: 'fatal', error: 'native_failure' })
              reject(new Error('native_failure'))
            }
            return
          }
          if (stopped) return
          if (frame.t === 'ready') {
            if (frame.value?.closeAck === true)
              released = new Promise<void>((done) => {
                acknowledged = done
              })
            resolve({
              post: (request) => engine.post(JSON.stringify(request)),
              close,
            })
          } else if (frame.t === 'fatal') {
            receive(frame)
            reject(new Error(frame.error ?? 'native_failure'))
            void close().catch(() => {})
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
