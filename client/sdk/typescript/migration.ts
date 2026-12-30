import { normalizeTarget, type Target } from '../hosts/common/protocol.js'
import { openChannel, type Host } from './common/channel.js'
import { conversationsAPI } from './conversations.js'
import { messagesAPI } from './messages.js'
import { storageAPI } from './storage.js'

/** 仅对独立目标库校准或离线复核，不可转为普通实例。旧内核必须拒绝专用启动命令。 */
export async function createMigrationClient(config: Target & { host: Host; online: boolean }) {
  const target = normalizeTarget(config)
  const online = config.online === true
  const { call, subscribe, shutdown } = await openChannel(config.host, target)
  const { list, get } = messagesAPI(call, subscribe)
  return {
    start: () => call<{ userId: string }>('migration.start', { userId: target.userId, online }),
    close: () => shutdown(false),
    sync: ({ conversationIds }: { conversationIds: string[] }) =>
      call<{ failed: { id: string; code: string }[] }>('sync', { ids: conversationIds, targeted: true }),
    conversations: { get: conversationsAPI(call, subscribe).get },
    messages: { list, get },
    cacheAttachment: (reference: { conversationId: string; messageId: string; fileId: string }) =>
      call<{ sizeBytes: number }>('migration.cache', reference),
    storage: { getUsage: storageAPI(call).getUsage },
  }
}
