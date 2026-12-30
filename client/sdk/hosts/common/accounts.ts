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
  prepared?(record: R, client: Client, lifetime: AbortSignal, onlineSignal: () => AbortSignal): void
  rotate?(record: R, session: Session): void
  validate?(record: R): Promise<void>
  /** 只读试点须在持有账号锁且未联网时排除可能自动提交的本地工作。 */
  requireEmptyQueue?: boolean
  revocationSession?(record: R): NativeSession
  nativeVault?: boolean
}

export function manage<R extends Account>(store: Platform<R>, attachments?: AttachmentOptions) {
  type Binding = {
    record: R
    client: Client
    readonly ended: boolean
    check: () => void
    verifyBeforeOnline?: () => Promise<Account['user']>
    flush: () => Promise<void>
    prepareHandoff: () => Promise<void>
  }
  let binding: Binding | undefined
  let tail: Promise<void> | undefined
  let cleanupFailed = false
  let closeUnconfirmed = false
  function checkRelease() {
    if (closeUnconfirmed) throw new AuthError('sdk_close_unconfirmed')
  }
  // 先占位再执行，避免回调重入。空闲时同步进入关闭屏障，不给旧实例留一次额外派发的机会。
  async function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const previous = tail
    let unlock!: () => void
    const turn = new Promise<void>((done) => {
      unlock = done
    })
    tail = turn
    try {
      if (previous) await previous
      return await work()
    } finally {
      if (tail === turn) tail = undefined
      unlock()
    }
  }
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    return enqueue(() => {
      if (cleanupFailed) {
        cleanupFailed = false
        throw new AuthError('storage')
      }
      return work()
    })
  }
  const snapshot = (b: Binding): ActiveAccount => ({
    account: publicAccount(b.record),
    client: b.client,
  })
  async function close(mode: 'close' | 'handoff' | 'logout' = 'close') {
    const previous = binding
    if (!previous) return checkRelease()
    // 切换失败时保留可用实例；显式关闭则无论存储是否正常都必须释放锁。
    if (mode === 'handoff' && !previous.ended) {
      await previous.flush()
      await previous.prepareHandoff()
    }
    binding = undefined
    if (mode === 'logout' && !previous.ended) await previous.client.logout()
    else await previous.client.close()
  }
  // 终止立即生效，释放归入同一条交接队列。只处理触发事件的实例，不按账号键清理后来者。
  function collect(ended: Binding, reported = false) {
    if (binding !== ended) return
    void enqueue(async () => {
      if (binding !== ended) return
      try {
        await close()
      } catch {
        // 直接 close/logout 的调用者会收到原错误；异步清理失败在下一次管理操作报告。
        if (!reported && !closeUnconfirmed) cleanupFailed = true
      }
    })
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
      if (!binding.ended) {
        if (initial) throw new AuthError('account_busy')
        const current = binding
        if (online && current.verifyBeforeOnline) {
          const user = await current.verifyBeforeOnline()
          current.check()
          current.record.user = user
        }
        await current.client.setOnline(online)
        current.check()
        if (online) current.verifyBeforeOnline = undefined
        return snapshot(current)
      }
      await close()
      // 读取记录期间旧实例可能已过期，必须在其释放锁后重新加载。
      if (!initial) record = await store.load(key)
    }
    let expired = false
    let failed = false
    let released = false
    let notifyExpired: (() => void) | undefined
    // 同一账号的索引写入、凭据轮换和失效删除必须按发起顺序提交。
    let saving = Promise.resolve()
    function persist() {
      // 已排队但尚未开始的资料保存只需跳过，不能在失效后变成重复删除。
      const remove = expired
      const job = saving.then(() => {
        if (remove) return store.remove(key)
        if (!expired) return store.save(record)
      })
      saving = job.catch(() => {})
      return job
    }
    let profileSave = Promise.resolve()
    // 传输清凭据回调和内核失效事件可能先后到达，只排入一次失效删除。
    function expire() {
      if (!expired) {
        expired = true
        profileSave = persist()
        void profileSave.catch(() => {})
      }
      return profileSave
    }
    const {
      client: engine,
      verifyAccount,
      prepareHandoff,
      lifetime,
      onlineSignal,
      onDrain,
      block,
      expire: invalidate,
    } = await prepareClient({
      ...target,
      online: false,
      attachments,
      host: store.host(record, initial, async (session) => {
        // 关闭中允许最后一轮轮换落盘；旧宿主已经释放后不能再碰同键的新登录。
        if (released) throw new AuthError('closed')
        if (!session) {
          const removed = expire()
          notifyExpired?.()
          return removed
        }
        if (expired) throw new AuthError('unauthorized')
        store.rotate?.(record, session)
        await persist()
      }),
    })
    let activated = false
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
    let stopping: Promise<void> | undefined
    let signingOut = false
    function check() {
      if (expired) throw new AuthError('unauthorized')
      if (failed) throw new AuthError('worker_failure')
      if (stopping || lifetime.aborted) throw new AuthError('closed')
    }
    async function release() {
      try {
        if (expired || failed) {
          // 终止通道不再执行草稿 drain，仍要在释放账号锁前等待资料写入或失效删除。
          try {
            await flush()
          } finally {
            await engine.close()
          }
        } else if (signingOut) await engine.logout()
        else await engine.close()
      } catch (error) {
        if ((error as Error)?.message === 'sdk_close_unconfirmed') closeUnconfirmed = true
        throw error
      } finally {
        released = true
        await saving
        if (!closeUnconfirmed && store.nativeVault && (expired || signingOut)) {
          try {
            await store.forget(key)
          } catch {
            throw new AuthError('local_logout_unconfirmed')
          }
        }
      }
    }
    // 直接关闭托管 Client 也要进入交接屏障；旧引用只能作用于自己。
    function direct(logout: boolean) {
      if (stopping) {
        if (logout && !signingOut) return Promise.reject(new AuthError('closed'))
        return stopping
      }
      signingOut = logout && !expired && !failed
      // 先建立屏障，再触发可能重入 close/logout 的同步取消回调。
      let start!: (job: Promise<void>) => void
      stopping = new Promise<void>((resolve) => {
        start = resolve
      })
      collect(next, true)
      start(release())
      return stopping
    }
    const client: Client = { ...engine, close: () => direct(false), logout: () => direct(true) }
    const next: Binding = {
      record,
      client,
      flush,
      prepareHandoff,
      check,
      get ended() {
        return expired || failed || !!stopping || lifetime.aborted
      },
    }
    onDrain(flush)
    if (!online && store.nativeVault) next.verifyBeforeOnline = verifyAccount
    try {
      client.subscribe((event) => {
        if (event.name === 'auth.expired') {
          void expire()
          collect(next)
        } else if (
          event.name === 'sync.failed' &&
          (event.data.scope === 'engine' || event.data.scope === 'history' || event.data.marked === false)
        ) {
          failed = true
          block()
          collect(next)
        } else if (event.name === 'account.changed' && !next.ended && event.data.id === userId) {
          record.user = { ...event.data }
          if (!activated) return
          profileSave = persist()
          void profileSave.catch(() => {})
        }
      })
      notifyExpired = invalidate
      store.prepared?.(record, client, lifetime, onlineSignal)
      // 读凭据到拿到账号写锁之间，其他进程可能已经完成轮换或注销。
      if (!initial) await store.validate?.(record)
      await client.start()
      if (store.requireEmptyQueue) {
        if (
          (await client.messages.pending()).length ||
          (await client.conversations.list({ includeHidden: true })).some((row) => row.readPending)
        )
          throw new AuthError('pending_local_work')
      }
      // 新账号只校验身份。启动实时、已读和待发任务必须等旧账号释放完毕。
      // 移动端首次校验成功后原生引擎才会把凭据写入安全存储。
      if (online && (!initial || store.nativeVault)) record.user = await verifyAccount()
      check()
      const previousTime = binding?.record.lastUsedAt ?? 0
      await close('handoff')
      checkRelease()
      check()
      if (online) await client.setOnline(true)
      check()
      // 交接和上线都成功后才提交恢复顺序。轮换期间仍以原时间保存新凭据。
      record.lastUsedAt = Math.max(Date.now(), previousTime + 1)
      activated = true
      await persist()
      check()
      binding = next
      return snapshot(next)
    } catch (error) {
      await saving
      await client.close()
      throw error
    }
  }
  async function signIn(server: Server, authenticate: () => Promise<SignedIn>) {
    checkRelease()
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
    checkRelease()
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
    current: () => (binding && !binding.ended ? snapshot(binding) : null),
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
          checkRelease()
          if (binding?.record.key === key) throw new AuthError('account_busy')
          const record = await store.load(key)
          if (record.key !== key || record.lastUsedAt !== lastUsedAt) throw new AuthError('account_changed')
          return store.logoutSaved!(record)
        }),
    }),
    close: () => exclusive(close),
    logout: () => exclusive(() => close('logout')),
    /** 仅移除此设备的保存记录。不会删除 SQLite、草稿或撤销其他设备的会话。 */
    remove: (key: string) =>
      exclusive(async () => {
        checkRelease()
        if (binding?.record.key === key) await close()
        if (!/^[0-9a-f]{64}$/.test(key)) throw new AuthError('invalid_account')
        await store.forget(key)
      }),
  }
}
