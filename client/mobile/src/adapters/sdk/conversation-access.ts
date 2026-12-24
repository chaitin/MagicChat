import type { SDKEvent } from "./contracts"

// 话题沿用父会话的访问边界，普通历史、定位窗口和详情订阅必须一起失效。
export function conversationAccessLost(event: SDKEvent, id: string, parentId?: string) {
  const related = (key: string) => !!key && (key === id || key === parentId)
  switch (event.name) {
    case "auth.expired":
      return true
    case "conversations.changed":
      return !!event.data?.removed?.some(related)
    case "group.changed":
      return event.data?.left && related(event.data.groupId)
    case "members.revoked":
      return related(event.data?.groupId)
    default:
      return false
  }
}
