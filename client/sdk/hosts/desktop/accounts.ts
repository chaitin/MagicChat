import type { Host, AttachmentOptions } from '../../typescript/index.js'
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
}

export function manage(options: AccountOptions, host: (o: Credentials & { directory: string }) => Host) {
  const { directory, safeStorage, attachments } = options
  const store = accountStore(directory, safeStorage)
  return manageAccounts<RecordWithSession>(
    {
      ...store,
      requireEmptyQueue: options.requireEmptyQueue,
      create: async (result) => ({
        ...result,
        key: await accountKey(result),
        lastUsedAt: 0,
      }),
      host: (record, _, onSession) => host({ directory, session: record.session, onSession }),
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
}
