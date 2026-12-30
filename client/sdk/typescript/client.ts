import { normalizeTarget, type Target } from '../hosts/common/protocol.js'
import type { AuthUser } from '../hosts/auth/types.js'
import { openChannel, type Host } from './common/channel.js'
import { SDKError, type Options } from './common/types.js'
import { businessRequest } from './business.js'
import { integrationsAPI } from './integrations.js'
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
import { SpeechSession, type SpeechAPI } from './portable/speech.js'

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
  const channel = await openChannel(config.host, target)
  const { call, subscribe, shutdown, device, lifetime, speechTransport, bindMeetingMedia } = channel
  const drafts = draftsAPI(call, channel)
  let cycle = new AbortController()
  cycle.abort()
  lifetime.addEventListener('abort', () => cycle.abort(), { once: true })
  let generation = 0
  const speech: SpeechAPI = {
    available: !!speechTransport,
    create(handlers) {
      if (!speechTransport) throw Error('unsupported_host')
      return new SpeechSession(speechTransport, cycle.signal, handlers)
    },
  }
  function enable(stamp: number) {
    if (generation === stamp && !lifetime.aborted && cycle.signal.aborted)
      cycle = new AbortController()
  }
  const client = {
    state: channel.state.api,
    speech,
    async start() {
      const stamp = generation
      const first = channel.state.api.current().lifecycle === 'idle'
      channel.state.starting()
      let result: { userId: string }
      try {
        result = await call<{ userId: string }>('start', {
          userId: target.userId,
          serverId: target.serverId,
          serverUrl: target.serverUrl,
          online: config.online ?? true,
          attachments: config.attachments,
        })
      } catch (error) {
        if (first && !lifetime.aborted) {
          if (error instanceof SDKError && error.execution === 'not_started')
            channel.state.startRejected()
          else channel.block()
        }
        throw error
      }
      if (config.online ?? true) enable(stamp)
      if (first) channel.state.started(!cycle.signal.aborted)
      return result
    },
    close: () => shutdown(false),
    subscribe,
    /** 复用当前账号的认证和调度，返回成功响应的 data；不进入离线队列。 */
    request: businessRequest(call),
    ...integrationsAPI(call, bindMeetingMedia),
    contacts: contactsAPI(call, subscribe),
    typing: typingAPI(call, subscribe),
    notifications: notificationsAPI(call, subscribe),
    device,
    avatars: avatarsAPI(call, lifetime),
    account: accountAPI(call),
    groups: groupsAPI(call),
    apps: appsAPI(call),
    attachments: attachmentAPI(call, subscribe, lifetime),
    storage: storageAPI(call),
    stickers: stickersAPI(call, subscribe, lifetime),
    async setOnline(online: boolean) {
      const stamp = ++generation
      if (!online) cycle.abort()
      else channel.state.resume()
      const pending = call<void>('online', { online })
      if (!online) channel.state.network(false)
      try {
        await pending
      } catch (error) {
        if (stamp === generation && cycle.signal.aborted) channel.state.network(false)
        throw error
      }
      if (online) enable(stamp)
      if (stamp === generation && !lifetime.aborted) channel.state.network(online)
    },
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
    presence: presenceAPI(call, subscribe, channel.state.api),
    drafts: drafts.api,
  }
  return {
    client,
    async verifyAccount() {
      // 离线交接的专用身份查询不经过普通 HTTP 调度，宿主可能只返回错误而不发失效帧。
      try {
        const user = await call<AuthUser>('account.verify')
        if (user?.id !== target.userId) throw new SDKError('account_mismatch')
        return user
      } catch (error) {
        if (error instanceof SDKError && ['unauthorized', 'account_mismatch'].includes(error.code))
          channel.expire()
        throw error
      }
    },
    prepareHandoff: drafts.prepareHandoff,
    draftRecovery: drafts.recovery,
    onDrain: channel.onDrain,
    block: channel.block,
    expire: channel.expire,
    onlineSignal: () => cycle.signal,
    lifetime,
  }
}
export type Client = Awaited<ReturnType<typeof createClient>>
