import type { Client, Host, AttachmentOptions } from '../../typescript/index.js'
import { prepareClient } from '../../typescript/client.js'
import {
  AuthError,
  createNativeAuth,
  revokeSession,
  type NativeAuthorize,
  type Server,
  type SignedIn,
} from '../auth/index.js'
import type { NativeSession, Session } from '../auth/types.js'

export type Account = Omit<SignedIn, 'session'> & {
  key: string
  lastUsedAt: number
}
export function publicAccount(record: Account): Account {
  const { serverId, serverUrl, userId, user, key, lastUsedAt } = record
  const { id, name, email, avatar, nickname, phone } = user
  return {
    serverId,
    serverUrl,
    userId,
    user: { id, name, email, avatar, nickname, phone },
    key,
    lastUsedAt,
  }
}
export type ActiveAccount = { account: Account; client: Client }
export type SignIn = Server & ({ email: string; password: string } | { email: string; code: string })
type Platform<R extends Account> = {
  check(server: Server): void
  create(result: SignedIn): Promise<R>
  list(): Promise<Account[]>
  load(key: string): Promise<R>
  save(record: R): Promise<void>
  remove(key: string): Promise<void>
  forget(key: string): Promise<void>
  logoutSaved?(record: R): Promise<boolean>
  host(
    record: R,
    initial: NativeSession | undefined,
    changed: (session?: Session | null) => Promise<void>,
  ): Host
  rotate?(record: R, session: Session): void
  validate?(record: R): Promise<void>
  revocationSession?(record: R): NativeSession
  nativeVault?: boolean
}

export function manage<R extends Account>(store: Platform<R>, attachments?: AttachmentOptions) {
  type Binding = {
    record: R
    client: Client
    expired: boolean
    failed?: boolean
    verifyBeforeOnline?: () => Promise<Account['user']>
    flush: () => Promise<void>
  }
  let binding: Binding | undefined
  let tail = Promise.resolve()
  let cleanupFailed = false
  // 只串行化登录、切换等生命周期操作，业务请求不经过这个队列。
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(() => {
      if (cleanupFailed) {
        cleanupFailed = false
        throw new AuthError('storage')
      }
      return work()
    })
    tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
  const snapshot = (b: Binding): ActiveAccount => ({
    account: publicAccount(b.record),
    client: b.client,
  })
  async function close(handoff = false) {
    const previous = binding
    // 切换失败时保留可用实例；显式关闭则无论存储是否正常都必须释放锁。
    if (handoff && previous) await previous.flush()
    binding = undefined
    if (previous) {
      try {
        if (!handoff) await previous.flush()
      } finally {
        await previous.client.close()
        if (previous.expired && store.nativeVault) await store.forget(previous.record.key)
      }
    }
  }
  async function activate(
    record: R,
    initial: NativeSession | undefined,
    online: boolean,
  ): Promise<ActiveAccount> {
    const { key, serverId, serverUrl, userId } = record
    const target = { serverId, serverUrl, userId }
    if (binding?.record.key === key) {
      // 同一账号只能持有一把引擎锁；不能为了试开新实例先销毁有效实例。
      if (initial && !binding.expired) throw new AuthError('account_busy')
      if (!initial && !binding.expired && !binding.failed) {
        const current = binding
        if (online && current.verifyBeforeOnline) {
          const user = await current.verifyBeforeOnline()
          if (user.id !== current.record.userId || current.expired) throw new AuthError('account_mismatch')
          if (current.failed) throw new AuthError('worker_failure')
          current.record.user = user
        }
        await current.client.setOnline(online)
        if (online) current.verifyBeforeOnline = undefined
        return snapshot(current)
      }
      await close(true)
    }
    let expired = false
    // 同一账号的索引写入、凭据轮换和失效删除必须按发起顺序提交。
    let saving = Promise.resolve()
    function persist() {
      const job = saving.then(() => (expired ? store.remove(key) : store.save(record)))
      saving = job.catch(() => {})
      return job
    }
    const { client, verifyAccount } = await prepareClient({
      ...target,
      online: false,
      attachments,
      host: store.host(record, initial, async (session) => {
        if (!session) {
          expired = true
          if (binding?.client === client) binding.expired = true
          await persist()
          return
        }
        if (expired) throw new AuthError('unauthorized')
        store.rotate?.(record, session)
        await persist()
      }),
    })
    let profileSave = Promise.resolve()
    let activated = false
    client.subscribe((event) => {
      if (
        store.nativeVault &&
        event.name === 'sync.failed' &&
        (event.data.scope === 'engine' || event.data.scope === 'history' || event.data.marked === false)
      ) {
        next.failed = true
        if (binding === next) {
          // 不销毁登录凭据；排在正在进行的交接之后，只收回故障实例。
          tail = tail
            .then(async () => {
              if (binding === next) await close()
            })
            .catch(() => {
              cleanupFailed = true
            })
        }
        return
      }
      if (event.name === 'auth.expired' && store.nativeVault) {
        expired = true
        next.expired = true
        profileSave = persist()
        void profileSave.catch(() => {})
        // HTTP 以外的失效事件也要清凭据。先释放原生锁，且不能清掉后来重登的实例。
        if (binding === next) {
          tail = tail
            .then(async () => {
              if (binding === next) await close()
            })
            .catch(() => {
              cleanupFailed = true
            })
        }
        return
      }
      if (event.name !== 'account.changed' || expired || event.data.id !== userId) return
      record.user = { ...event.data }
      if (!activated) return
      profileSave = persist()
      // 异步事件不能抛到监听循环；list 和 close 会等待并报告存储错误。
      void profileSave.catch(() => {})
    })
    async function flush() {
      let saved
      do {
        saved = profileSave
        try {
          await saved
        } catch {
          if (saved !== profileSave) continue
          // 原实例仍持有账号锁，允许恢复存储后再次交接。
          saved = profileSave = persist()
          await saved
        }
      } while (saved !== profileSave)
    }
    const next: Binding = { record, client, expired: false, flush }
    if (!online && store.nativeVault) next.verifyBeforeOnline = verifyAccount
    try {
      // 读凭据到拿到账号写锁之间，其他进程可能已经完成轮换或注销。
      if (!initial) await store.validate?.(record)
      await client.start()
      // 新账号只校验身份。启动实时、已读和待发任务必须等旧账号释放完毕。
      // 移动端首次校验成功后原生引擎才会把凭据写入安全存储。
      if (online && (!initial || store.nativeVault)) record.user = await verifyAccount()
      if (expired) throw new AuthError('unauthorized')
      if (next.failed) throw new AuthError('worker_failure')
      const previousTime = binding?.record.lastUsedAt ?? 0
      await close(true)
      if (next.failed) throw new AuthError('worker_failure')
      if (online) await client.setOnline(true)
      if (expired) throw new AuthError('unauthorized')
      // 交接和上线都成功后才提交恢复顺序。轮换期间仍以原时间保存新凭据。
      record.lastUsedAt = Math.max(Date.now(), previousTime + 1)
      activated = true
      await persist()
      if (expired) throw new AuthError('unauthorized')
      if (next.failed) throw new AuthError('worker_failure')
      binding = next
      return snapshot(next)
    } catch (error) {
      await saving
      await client.close()
      if (expired && store.nativeVault) await store.forget(key)
      throw error
    }
  }
  async function signIn(server: Server, authenticate: () => Promise<SignedIn>) {
    store.check(server)
    const result = await authenticate()
    let record: R | undefined
    try {
      record = await store.create(result)
      return await activate(record, result.session, true)
    } catch (error) {
      await revokeSession(result, (record && store.revocationSession?.(record)) ?? result.session).catch(
        () => {},
      )
      throw error
    }
  }
  async function restore(key?: string, opts: { online?: boolean } = {}) {
    const selected = key ?? (await store.list())[0]?.key
    if (!selected) throw new AuthError('account_not_found')
    return activate(await store.load(selected), undefined, opts.online !== false)
  }
  return {
    list: () =>
      exclusive(async () => {
        await binding?.flush()
        return store.list()
      }),
    current: () => (binding && !binding.expired && !binding.failed ? snapshot(binding) : null),
    login: (input: SignIn, signal?: AbortSignal) =>
      exclusive(() => signIn(input, () => createNativeAuth(input).login(input, signal))),
    loginWithThirdParty: (server: Server, key: string, open: NativeAuthorize, signal?: AbortSignal) =>
      exclusive(() => signIn(server, () => createNativeAuth(server).loginWithThirdParty(key, open, signal))),
    restore: (key?: string, opts?: { online?: boolean }) => exclusive(() => restore(key, opts)),
    switchTo: (key: string, opts?: { online?: boolean }) => exclusive(() => restore(key, opts)),
    ...(store.logoutSaved && {
      /** 仅限非活动账号。false 表示本机已移除、远端撤销未确认，不能重放。 */
      logoutSaved: (key: string, lastUsedAt: number) =>
        exclusive(async () => {
          if (binding?.record.key === key) throw new AuthError('account_busy')
          const record = await store.load(key)
          if (record.key !== key || record.lastUsedAt !== lastUsedAt) throw new AuthError('account_changed')
          return store.logoutSaved!(record)
        }),
    }),
    close: () => exclusive(close),
    logout: () =>
      exclusive(async () => {
        const current = binding
        if (!current) return
        binding = undefined
        try {
          if (current.expired) await current.client.close()
          else await current.client.logout()
        } finally {
          if (store.nativeVault) {
            try {
              await store.forget(current.record.key)
            } catch {
              throw new AuthError('local_logout_unconfirmed')
            }
          }
        }
      }),
    /** 仅移除此设备的保存记录。不会删除 SQLite、草稿或撤销其他设备的会话。 */
    remove: (key: string) =>
      exclusive(async () => {
        if (binding?.record.key === key) await close()
        if (!/^[0-9a-f]{64}$/.test(key)) throw new AuthError('invalid_account')
        await store.forget(key)
      }),
  }
}
