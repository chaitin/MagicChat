import { useCallback, useState } from "react"
import { Alert } from "react-native"
import type { ClientConversation } from "@/core/models"
import { useTargetMessageNavigation } from "../messages/use-target-message-navigation"
import { useSDKHistory, type HistoryScope } from "./use-history"

export function useChatWindow(
  session: HistoryScope,
  conversation: ClientConversation,
  initialMessageId: string,
  routeActive: boolean,
  resetInput: () => void,
) {
  const [anchor, setAnchor] = useState(initialMessageId)
  // 只解除历史窗口，不清空高亮目标，也不碰输入框草稿。
  const followLatest = useCallback(() => setAnchor(""), [])
  const history = useSDKHistory(session, conversation, anchor, routeActive, followLatest)
  const [location, setLocation] = useState({ id: initialMessageId, request: 0 })
  function showLatest() {
    if (!anchor) return
    setAnchor("")
    resetInput()
    setLocation((value) => ({ id: "", request: value.request + 1 }))
  }
  useTargetMessageNavigation({
    fetchOlderMessages: history.fetchOlder,
    hasOlder: history.hasOlder,
    isFetchingOlder: history.isFetchingOlder,
    isLoading: history.isLoading,
    messages: history.messages,
    targetMessageId: routeActive && !anchor ? location.id : "",
    scopeKey: conversation.id,
    requestKey: location.request,
    onUnavailable: () => {
      setLocation((value) => ({ ...value, id: "" }))
      Alert.alert("无法定位消息", "原消息不存在或已不可见")
    },
  })
  function locate(id: string) {
    if (anchor && !history.confirmed.some((row) => row.id === id)) setAnchor(id)
    setLocation((value) => ({ id, request: value.request + 1 }))
  }
  return { history, position: { ...location, anchor, locate, showLatest } }
}
