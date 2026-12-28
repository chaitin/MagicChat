import { normalizeTarget, type Target } from '../hosts/common/protocol.js'
import type { AuthUser } from '../hosts/auth/types.js'
import { openChannel, type Host } from './common/channel.js'
import type { Options } from './common/types.js'
import { businessRequest } from './business.js'
import { accountAPI } from './account.js'
import { avatarsAPI } from './avatars.js'
import { contactsAPI } from './contacts.js'
import { presenceAPI } from './presence.js'
import { groupsAPI } from './groups.js'
import { appsAPI } from './apps.js'
import { typingAPI, notificationsAPI } from './realtime.js'
import { attachmentAPI, type AttachmentOptions } from './attachments.js'
import { messagesAPI } from './messages.js'
import { topicsAPI } from './topics.js'
import { conversationsAPI } from './conversations.js'
import { draftsAPI } from './drafts.js'
import { storageAPI } from './storage.js'
import { stickersAPI } from './stickers.js'

export type Config = Target & {
  host: Host
  online?: boolean
  attachments?: AttachmentOptions
}

export async function createClient(config: Config) {
  return (await prepareClient(config)).client
}

// 仅供账号管理器交接使用。验证沿用新实例的传输和凭据轮换，不开放给业务层。
export async function prepareClient(config: Config) {
  const target = normalizeTarget(config)
  const { call, subscribe, shutdown, device } = await openChannel(config.host, target)
  const client = {
    start: () =>
      call<{ userId: string }>('start', {
        userId: target.userId,
        online: config.online ?? true,
        attachments: config.attachments,
      }),
    close: () => shutdown(false),
    subscribe,
    /** 复用当前账号的认证和调度，返回成功响应的 data；不进入离线队列。 */
    request: businessRequest(call),
    contacts: contactsAPI(call, subscribe),
    typing: typingAPI(call, subscribe),
    notifications: notificationsAPI(call, subscribe),
    device,
    avatars: avatarsAPI(call),
    account: accountAPI(call),
    groups: groupsAPI(call),
    apps: appsAPI(call),
    attachments: attachmentAPI(call, subscribe),
    storage: storageAPI(call),
    stickers: stickersAPI(call, subscribe),
    setOnline: (online: boolean) => call<void>('online', { online }),
    /** 主动重建在线连接。返回表示已受理，实时就绪以 connection.changed 为准。 */
    reconnect: () => call<void>('reconnect'),
    logout: () => shutdown(true),
    /** 旧数组形式的 [] 仍表示全量校准；新代码用对象形式，空集合不联网。 */
    sync: (scope: string[] | { conversationIds: string[] } = [], o?: Options) =>
      call<{ failed: { id: string; code: string }[] }>(
        'sync',
        Array.isArray(scope) ? { ids: scope } : { ids: scope?.conversationIds, targeted: true },
        o,
      ),
    messages: messagesAPI(call, subscribe),
    topics: topicsAPI(call),
    conversations: conversationsAPI(call, subscribe),
    presence: presenceAPI(call, subscribe),
    drafts: draftsAPI(call),
  }
  return { client, verifyAccount: () => call<AuthUser>('account.verify') }
}
export type Client = Awaited<ReturnType<typeof createClient>>
