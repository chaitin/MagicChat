import { shouldShowMessageTimeMarker, type PresentedMessage } from "@/domain/messages/message-presenter"

type MessageRow = { key: string; message: PresentedMessage; type: "message" }
type TimeRow = { createdAt: string; key: string; type: "time" }
export type MessageListItem = MessageRow | TimeRow

type CachedRow = {
  row: MessageRow
  olderId?: string
  olderAt?: string
  marker?: TimeRow
}

// 展示模型不可变。时间分隔依赖相邻两条消息，不保留指向整段历史的链式引用。
export function createMessageListBuilder(reuse: boolean) {
  const cache = reuse ? new WeakMap<PresentedMessage, CachedRow>() : undefined
  return (messages: PresentedMessage[]): MessageListItem[] => {
    const items: MessageListItem[] = []
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      if (!message) continue
      const older = messages[index + 1]
      const cached = cache?.get(message)
      const row: MessageRow = cached?.row ?? { key: "message:" + message.id, message, type: "message" }
      items.push(row)
      if (cached && cached.olderId === older?.id && cached.olderAt === older?.createdAt) {
        if (cached.marker) items.push(cached.marker)
        continue
      }
      let marker: TimeRow | undefined
      if (older && shouldShowMessageTimeMarker(older.createdAt, message.createdAt)) {
        marker = { createdAt: message.createdAt, key: "time:" + older.id + ":" + message.id, type: "time" }
        items.push(marker)
      }
      cache?.set(message, { row, olderId: older?.id, olderAt: older?.createdAt, marker })
    }
    return items
  }
}
