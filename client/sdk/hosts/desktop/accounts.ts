import type { Client, Host, AttachmentOptions } from '../../typescript/index.js'
import { prepareClient } from '../../typescript/client.js'
import { accountKey } from '../common/protocol.js'
import {
  accountStore,
  publicAccount,
  type Account,
  type SafeStorage,
  type RecordWithSession,
} from './account-store.js'
import {
  AuthError,
  createNativeAuth,
  nativeSession,
  revokeSession,
  type NativeAuthorize,
  type Server,
  type SignedIn,
} from '../auth/index.js'
import type { Credentials } from '../common/network.js'
import { lockAccount } from './database.js'

export type AccountOptions = {
  directory: string
  safeStorage: SafeStorage
  attachments?: AttachmentOptions
}
export type ActiveAccount = { account: Account; client: Client }
export type SignIn = Server & ({ email: string; password: string } | { email: string; code: string })
type Binding = { record: RecordWithSession; client: Client; expired: boolean; flush: () => Promise<void> }

export function manage(options: AccountOptions, host: (o: Credentials & { directory: string }) => Host) {
  const { directory, safeStorage, attachments } = options
  const store = accountStore(directory, safeStorage)
  let binding: Binding | undefined
  let tail = Promise.resolve()
  // 只串行化登录、切换等生命周期操作，业务请求不经过这个队列。
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work)
    tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
  const snapshot = (b: Binding): ActiveAccount => ({ account: publicAccount(b.record), client: b.client })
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
      }
    }
  }
  async function activate(
    record: RecordWithSession,
    fresh: boolean,
    online: boolean,
  ): Promise<ActiveAccount> {
    const { key, serverId, serverUrl, userId } = record
    const target = { serverId, serverUrl, userId }
    if (binding?.record.key === key) {
      if (!fresh && !binding.expired) {
        await binding.client.setOnline(online)
        return snapshot(binding)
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
      host: host({
        directory,
        session: record.session,
        onSession: async (session) => {
          if (!session) {
            expired = true
            if (binding?.client === client) binding.expired = true
            await persist()
            return
          }
          if (expired) throw new AuthError('unauthorized')
          record.session = nativeSession(session)
          await persist()
        },
      }),
    })
    let profileSave = Promise.resolve()
    client.subscribe((event) => {
      if (event.name !== 'account.changed' || expired || event.data.id !== userId) return
      record.user = { ...event.data }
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
    try {
      // 读凭据到拿到账号写锁之间，其他进程可能已经完成轮换或注销。
      if (!fresh && (await store.load(key)).session.refresh_token !== record.session.refresh_token)
        throw new AuthError('account_changed')
      await client.start()
      // 新账号只校验身份。启动实时、已读和待发任务必须等旧账号释放完毕。
      if (!fresh && online) record.user = await verifyAccount()
      if (expired) throw new AuthError('unauthorized')
      record.lastUsedAt = Date.now()
      await persist()
      if (expired) throw new AuthError('unauthorized')
      await close(true)
      if (online) await client.setOnline(true)
      if (expired) throw new AuthError('unauthorized')
      binding = next
      return snapshot(next)
    } catch (error) {
      await client.close()
      throw error
    }
  }
  async function signIn(authenticate: () => Promise<SignedIn>) {
    store.check()
    const result = await authenticate()
    const record = { ...result, key: await accountKey(result), lastUsedAt: Date.now() }
    try {
      return await activate(record, true, true)
    } catch (error) {
      await revokeSession(result, record.session).catch(() => {})
      throw error
    }
  }
  async function restore(key?: string, opts: { online?: boolean } = {}) {
    const selected = key ?? (await store.list())[0]?.key
    if (!selected) throw new AuthError('account_not_found')
    return activate(await store.load(selected), false, opts.online !== false)
  }
  return {
    list: () =>
      exclusive(async () => {
        await binding?.flush()
        return store.list()
      }),
    current: () => (binding && !binding.expired ? snapshot(binding) : null),
    login: (input: SignIn, signal?: AbortSignal) =>
      exclusive(() => signIn(() => createNativeAuth(input).login(input, signal))),
    loginWithThirdParty: (server: Server, key: string, open: NativeAuthorize, signal?: AbortSignal) =>
      exclusive(() => signIn(() => createNativeAuth(server).loginWithThirdParty(key, open, signal))),
    restore: (key?: string, opts?: { online?: boolean }) => exclusive(() => restore(key, opts)),
    switchTo: (key: string, opts?: { online?: boolean }) => exclusive(() => restore(key, opts)),
    close: () => exclusive(close),
    logout: () =>
      exclusive(async () => {
        const current = binding
        if (!current) return
        binding = undefined
        if (current.expired) {
          await current.client.close()
          return
        }
        await current.client.logout()
      }),
    /** 仅移除此设备的保存记录。不会删除 SQLite、草稿或撤销其他设备的会话。 */
    remove: (key: string) =>
      exclusive(async () => {
        if (binding?.record.key === key) await close()
        if (!/^[0-9a-f]{64}$/.test(key)) throw new AuthError('invalid_account')
        const { owner } = lockAccount(directory, key)
        try {
          await store.remove(key)
        } finally {
          owner.close()
        }
      }),
  }
}
