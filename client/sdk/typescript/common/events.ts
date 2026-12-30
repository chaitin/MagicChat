import type { AuthUser } from '../../hosts/auth/types.js'
import type { AttachmentState, TransferProgress } from '../attachments.js'
import type { Message } from '../messages.js'
import type { Presence } from '../presence.js'
import type { IncomingNotification, TypingStatus } from '../realtime.js'
import type { Subscribe, SDKErrorInfo } from './types.js'

type ErrorData = {
  code: string
  id?: string
  scope?: string
  conversationId?: string
  marked?: boolean
}
type ChangedIds = { ids: string[]; removed: string[] }
type Entity = 'user' | 'app' | 'group'
type ProfileKind = 'users' | 'apps' | 'groups'
// 实时回显先于 HTTP 回执时，仅包含稳定标识和最终状态，不保证具备整条消息。
export type SendStatusChanged = {
  conversationId: string
  localId: number
  clientMessageId: string
  messageId?: string
  status: Message['sendStatus']
  errorInfo?: SDKErrorInfo
}
type SendChange = SendStatusChanged &
  (
    | Message
    | {
        conversationId: string
        localId: number
        client_message_id: string
        id: string
        sendStatus: 'sent'
      }
  )

interface EventData {
  'meeting.state': import('../meeting-media.js').RTCCoreState
  'meeting.attention': null
  'meeting.minimize': null
  'meeting.invalidated': null
  'meeting.session': { origin: string }
  'integrations.changed': import('../integrations.js').ModuleSnapshot
  'integrations.failed': { code: string }
  'account.changed': AuthUser
  'auth.expired': null
  'connection.changed': 'connecting' | 'ready' | 'disconnected' | 'offline'
  'contacts.changed': {
    initial: boolean
    users: string[]
    groups: string[]
    apps: string[]
  }
  'contacts.refreshed': null
  'profiles.changed': ChangedIds & { kind: ProfileKind }
  'profiles.invalidated': {
    id: string
    scope?: ProfileKind
    type?: Entity
    version?: number
  }
  'profiles.cleaned': { id: string; scope: ProfileKind }
  'app.changed': { appId: string; operation: string; syncPending: boolean }
  'group.changed': { groupId: string; left: boolean }
  'members.revoked': { groupId: string }
  'presence.changed': Presence & { kind: Entity; id: string }
  'presence.reset': null
  'avatar.changed': { kind: Entity; id: string }
  'stickers.changed': null
  'stickers.error': ErrorData
  'attachment.changed': AttachmentState
  'attachment.progress': TransferProgress
  'conversations.changed': ChangedIds
  'draft.changed': { conversationId: string }
  'message.send_status_changed': SendChange
  'messages.changed': {
    conversationId: string
    ids?: string[]
    removedSeqs?: number[]
    message?: Message
  }
  'notification.incoming': IncomingNotification
  'typing.changed': TypingStatus | { conversationId: string; status: null }
  'typing.failed': { conversationId: string; code: string }
  'read.confirmed': { conversationId: string; upToSeq: number }
  'read.failed': { conversationId: string; code: string; retrying: boolean }
  'device.reported': { platform: 'android' | 'ios' | 'desktop'; foreground: boolean }
  'sync.completed': { scope?: 'all' | 'targeted'; failed: { id: string; code: string }[] }
  'device.failed': ErrorData
  'sync.failed': ErrorData
  'contacts.failed': ErrorData
  'outbox.failed': ErrorData
  'avatar.error': ErrorData
  'attachment.error': ErrorData
}

/** 根据事件名缩小数据类型，避免将另一类事件的字段误当作当前载荷。 */
export type Event = {
  [Name in keyof EventData]: { name: Name; data: EventData[Name] }
}[keyof EventData]

// 资料模块还可接收自定义宿主的开放事件源。只向模块分发它实际消费的事件。
export type EventSource = (handler: (event: { name: string; data: unknown }) => void) => () => void
export function profileEvents(source: EventSource): Subscribe {
  return (handler) =>
    source((event) => {
      switch (event.name) {
        case 'presence.reset':
        case 'connection.changed':
        case 'contacts.refreshed':
          break
        case 'presence.changed':
        case 'members.revoked':
        case 'group.changed':
        case 'profiles.invalidated':
        case 'profiles.changed':
        case 'contacts.changed':
          if (!event.data || typeof event.data !== 'object') return
          break
        default:
          return
      }
      handler(event as Event)
    })
}
