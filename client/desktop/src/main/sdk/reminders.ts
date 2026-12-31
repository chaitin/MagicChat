import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import type { NotificationSettings } from "../../shared/desktop.ts"
import { isMessageNotificationSuppressed } from "../account/message-notification-policy.ts"
import { historyFloor, isRevoked } from "../../../../shared/sdk-display.ts"

type Client = ActiveAccount["client"]
type Notice = Parameters<Parameters<Client["notifications"]["subscribe"]>[0]>[0]
export type DesktopSession = {
  client: Client
  userId: string
  targetId: string
  signal: AbortSignal
  current: () => boolean
  selected: () => string | undefined
  resumeMessages?: () => void
}
export type Destination = { targetId: string; conversationId: string; messageId: string }
type Host = {
  focused: () => boolean
  settings: () => NotificationSettings
  available: () => Promise<boolean>
  play: () => void
  open: (destination: Destination) => void
  badge: (count: number) => void
  show: (body: string, click: () => void, done: () => void) => () => void
}
// 业务静音、本人消息及补拉去重由 SDK 处理。这里仅处理窗口可见性和系统交付的生命周期。
export function bindReminders(account: DesktopSession, host: Host) {
  const { client, targetId, signal } = account
  let stopped = false,
    blocked = false,
    epoch = 0,
    unread = 0
  const seen = new Set<string>()
  const showing = new Map<string, { conversationId: string; close: () => void }>()
  const checks = new Set<{ target: Destination; changed: boolean; cancelled: boolean }>()
  const live = () => !stopped && !signal.aborted && account.current()
  function dismiss(id: string) {
    const active = showing.get(id)
    showing.delete(id)
    active?.close()
  }
  function clear() {
    epoch++
    for (const check of checks) check.cancelled = true
    for (const id of showing.keys()) dismiss(id)
  }
  function foreground(conversationId: string) {
    const selected = account.selected()
    return isMessageNotificationSuppressed(
      { targetId, conversationId },
      selected ? { targetId, conversationId: selected } : null,
      host.focused(),
    )
  }
  async function visible({ conversationId, messageId }: Destination) {
    if (!live() || blocked) return false
    const row = await client.messages.get(messageId, { signal })
    if (
      !row ||
      row.sendStatus !== "sent" ||
      row.id !== messageId ||
      row.conversationId !== conversationId ||
      row.conversation_id !== conversationId ||
      isRevoked(row) ||
      !live()
    )
      return false
    const room = await client.conversations.get(conversationId, { signal })
    return (
      !!room &&
      room.id === conversationId &&
      !room.hidden &&
      !room.archived &&
      !room.muted &&
      (room.type !== "topic" || room.participating === true) &&
      row.seq >= historyFloor(room, Infinity) &&
      row.seq > room.lastReadSeq &&
      live() &&
      !blocked
    )
  }
  // 消息和会话是两次异步读取。两者之间即使还没有系统通知，也不能漏掉撤回或撤权。
  async function confirm(target: Destination, deliver: () => void) {
    const check = { target, changed: false, cancelled: false }
    checks.add(check)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        check.changed = false
        if (!(await visible(target)) || check.cancelled || blocked || !live()) return false
        if (check.changed) continue
        // 校验通过与实际交付之间不再让出事件循环。
        deliver()
        return true
      }
      return false
    } finally {
      checks.delete(check)
    }
  }
  async function incoming(event: Notice) {
    if (
      !live() ||
      event.userId !== account.userId ||
      !event.messageId ||
      !event.conversationId ||
      seen.has(event.messageId)
    )
      return
    seen.add(event.messageId)
    if (seen.size > 512) seen.delete(seen.values().next().value!)
    const { messageId, conversationId } = event
    const destination = { targetId, conversationId, messageId }
    const stamp = epoch
    const allow = () => stamp === epoch && live() && !blocked && !foreground(conversationId)
    if (!allow()) return
    const settings = host.settings()
    if (!settings.desktopEnabled && !settings.soundEnabled) return
    if (
      !(await confirm(destination, () => {
        if (allow() && host.settings().soundEnabled) host.play()
      }))
    )
      return
    if (!allow() || !host.settings().desktopEnabled || !(await host.available()) || !allow()) return
    await confirm(destination, () => {
      if (!allow() || !host.settings().desktopEnabled) return
      const body = host.settings().showMessagePreview
        ? (event.sender + "：" + event.summary).replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 200)
        : "收到新消息"
      while (showing.size >= 8) dismiss(showing.keys().next().value!)
      const click = () => {
        if (!showing.has(messageId)) return
        dismiss(messageId)
        void confirm(destination, () => {
          if (stamp === epoch) host.open(destination)
        }).catch(() => {})
      }
      const close = host.show(body, click, () => showing.delete(messageId))
      showing.set(messageId, { conversationId, close })
    })
  }
  const offNotice = client.notifications.subscribe((event) => {
    void incoming(event).catch(() => {})
  })
  const offCount = client.conversations.watchUnreadSummary((value) => {
    if (!live()) return
    unread = value.unmuted
    host.badge(blocked ? 0 : unread)
  })
  const offChanges = client.subscribe((event) => {
    if (!live() || (event.name !== "messages.changed" && event.name !== "conversations.changed"))
      return
    for (const check of checks) {
      const { conversationId, messageId } = check.target
      if (event.name === "conversations.changed") {
        if (event.data.removed.includes(conversationId)) check.cancelled = true
        else if (event.data.ids.includes(conversationId)) check.changed = true
      } else if (event.data.conversationId === conversationId) {
        const row = event.data.message
        if (row?.id === messageId && isRevoked(row)) check.cancelled = true
        else if (
          !event.data.ids?.length ||
          event.data.ids.includes(messageId) ||
          event.data.removedSeqs?.length
        )
          check.changed = true
      }
    }
    for (const [messageId, { conversationId }] of showing) {
      if (event.name === "conversations.changed" && event.data.removed.includes(conversationId)) {
        dismiss(messageId)
        continue
      }
      if (
        (event.name === "messages.changed" && event.data.conversationId === conversationId) ||
        (event.name === "conversations.changed" && event.data.ids.includes(conversationId))
      ) {
        void visible({ targetId, messageId, conversationId })
          .then((ok) => {
            if (!ok) dismiss(messageId)
          })
          .catch(() => dismiss(messageId))
      }
    }
  })
  function stop() {
    if (stopped) return
    stopped = true
    clear()
    offNotice()
    offCount()
    offChanges()
    host.badge(0)
    signal.removeEventListener("abort", stop)
  }
  signal.addEventListener("abort", stop, { once: true })
  return {
    stop,
    clear,
    focus() {
      for (const [id, row] of showing) if (foreground(row.conversationId)) dismiss(id)
    },
    availability(unavailable: boolean) {
      blocked = unavailable
      if (blocked) clear()
      host.badge(blocked ? 0 : unread)
    },
  }
}
