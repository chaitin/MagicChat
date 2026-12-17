import type { Call, Subscribe } from './common/types.js'
import type { LinkedProfile } from './contacts.js'
export type TypingStatus = {
  conversationId: string
  sender: { type: 'user' | 'app'; id: string }
  status: string
  expiresAt: number
}
export type IncomingNotification = {
  userId: string
  conversationId: string
  messageId: string
  senderType: 'user' | 'app'
  senderId: string
  sender: string
  senderProfile: LinkedProfile | null
  summary: string
  mentioned: boolean
}
export function notificationsAPI(call: Call, subscribe: Subscribe) {
  return {
    /** 只控制本账号本次运行的本地通知，不会修改服务端免打扰设置。 */
    setEnabled: (enabled: boolean) => call<void>('notifications.enabled', { enabled }),
    /** 仅发出符合业务条件的提醒事件。窗口焦点、当前页面和系统展示由平台处理。 */
    subscribe: (handler: (value: IncomingNotification) => void) =>
      subscribe((e) => {
        if (e.name === 'notification.incoming') handler(e.data)
      }),
  }
}

export function typingAPI(call: Call, subscribe: Subscribe) {
  const get = (conversationId: string) => call<TypingStatus | null>('typing.get', { conversationId })
  return {
    /** 平台提供状态文本（去空白后 1～32 个 Unicode 字符），相同状态复用续报。 */
    start: (conversationId: string, status: string) =>
      call<void>('typing.start', { conversationId, status }),
    stop: (conversationId: string) => call<void>('typing.stop', { conversationId }),
    get,
    watch(
      conversationId: string,
      handler: (value: TypingStatus | null) => void,
      onError?: (e: unknown) => void,
    ) {
      const key = conversationId.toLowerCase()
      let active = true,
        seen = false
      const off = subscribe((e) => {
        if (e.name === 'typing.changed' && e.data.conversationId === key) {
          seen = true
          handler(e.data.status === null ? null : e.data)
        }
      })
      void get(key).then(
        (value) => {
          if (active && !seen) handler(value)
        },
        (error) => {
          if (active && !seen) onError?.(error)
        },
      )
      return () => {
        active = false
        off()
      }
    },
  }
}
