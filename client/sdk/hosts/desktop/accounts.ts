import type { Client, Host, AttachmentOptions } from '../../typescript/index.js'
import { SDKError } from '../../typescript/common/types.js'
import type { ApplicationRequest, ApplicationTransport } from './application.js'
import { accountKey } from '../common/protocol.js'
import { manage as manageAccounts } from '../common/accounts.js'
import { accountStore, type SafeStorage, type RecordWithSession } from './account-store.js'
import { AuthError, nativeSession } from '../auth/index.js'
import type { Credentials } from '../common/network.js'
import { lockAccount } from './database.js'

export type { ActiveAccount, SignIn } from '../common/accounts.js'
export type AccountOptions = {
  directory: string
  safeStorage: SafeStorage
  /** 启动前拒绝已有待发或待报已读的账号，不代替应用的 IPC 白名单。 */
  requireEmptyQueue?: boolean
  attachments?: AttachmentOptions
  /** 仅可信主进程注册。将应用操作映射成受控请求，未注册或只读模式下完全禁用。 */
  applicationRoute?: (operation: unknown) => ApplicationRequest
}

export function manage(
  options: AccountOptions,
  host: (o: Credentials & { directory: string }, attach?: (send: ApplicationTransport) => void) => Host,
) {
  const { directory, safeStorage, attachments } = options
  const store = accountStore(directory, safeStorage)
  const route = options.requireEmptyQueue ? undefined : options.applicationRoute
  // 试开的账号未必会接管。先按本次加载的记录配对，再绑定具体实例，不能按账号键复用。
  const opening = new WeakMap<RecordWithSession, ApplicationTransport>()
  const bindings = new WeakMap<
    Client,
    { send: ApplicationTransport; lifetime: AbortSignal; online: () => AbortSignal }
  >()
  const manager = manageAccounts<RecordWithSession>(
    {
      ...store,
      requireEmptyQueue: options.requireEmptyQueue,
      create: async (result) => ({
        ...result,
        key: await accountKey(result),
        lastUsedAt: 0,
      }),
      host: (record, _, onSession) =>
        host(
          { directory, session: record.session, onSession },
          route ? (send) => opening.set(record, send) : undefined,
        ),
      prepared(record, client, lifetime, online) {
        const send = opening.get(record)
        if (!send) return
        opening.delete(record)
        bindings.set(client, { send, lifetime, online })
        lifetime.addEventListener('abort', () => bindings.delete(client), { once: true })
      },
      rotate(record, session) {
        record.session = nativeSession(session)
      },
      revocationSession: (record) => record.session,
      async validate(record) {
        if ((await store.load(record.key)).session.refresh_token !== record.session.refresh_token)
          throw new AuthError('account_changed')
      },
      async forget(key) {
        const { owner } = lockAccount(directory, key)
        try {
          await store.remove(key)
        } finally {
          owner.close()
        }
      },
    },
    attachments,
  )
  return {
    ...manager,
    async requestApplicationJSON(client: Client, operation: unknown, signal?: AbortSignal): Promise<string> {
      if (!route) throw new SDKError('request_not_allowed', 'not_started')
      const binding = bindings.get(client)
      if (!binding || manager.current()?.client !== client) throw new SDKError('closed', 'not_started')
      const online = binding.online()
      if (online.aborted) throw new SDKError('offline', 'not_started')
      if (signal?.aborted) throw new SDKError('cancelled', 'not_started')
      const raw = await binding.send(route(operation), online, binding.lifetime, signal)
      if (manager.current()?.client !== client || online.aborted || signal?.aborted)
        throw new SDKError('closed', 'unknown', false)
      return raw
    },
  }
}
