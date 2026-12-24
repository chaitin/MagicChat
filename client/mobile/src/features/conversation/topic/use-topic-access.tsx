import { useRef, useState, type RefObject } from "react"
import { Keyboard, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import type { ClientConversation, ClientMessage } from "@/core/models"
import { useXGUITheme, useXGUIToast, XGUIButton, XGUIDialog } from "@/xgui"
import { createTopic, participateTopic, readTopic, type TopicAPI } from "./topic-actions"

export function useTopicAccess(
  api: TopicAPI,
  conversation: ClientConversation,
  messages: ClientMessage[],
  live: RefObject<boolean>,
  onOpen: (card: ClientConversation) => void,
) {
  const topicRequest = useRef(false)
  const [topicBusy, setTopicBusy] = useState(false)
  const toast = useXGUIToast()
  async function accessTopic(operation: () => Promise<ClientConversation | undefined>) {
    if (!live.current || topicRequest.current) return
    topicRequest.current = true
    setTopicBusy(true)
    Keyboard.dismiss()
    try {
      const next = await operation()
      if (live.current && next) onOpen(next)
    } catch {
      if (live.current)
        toast.show({ type: "error", modal: false, message: "未能确认话题状态，请检查网络和权限后重试。" })
    } finally {
      topicRequest.current = false
      // 离开时请求可能仍在等待。只取消导航，不能让返回后的参与按钮一直处于忙碌状态。
      setTopicBusy(false)
    }
  }
  function openTopic(id: string) {
    if (conversation.type === "topic") return
    const source = messages.find((row) => row.topic?.conversationId === id && row.body.type !== "revoked")
    if (source) void accessTopic(() => readTopic(api, conversation.id, source.id, id))
  }
  return {
    busy: topicBusy,
    openTopic,
    create:
      conversation.type === "topic"
        ? undefined
        : (id: string) => accessTopic(() => createTopic(api, conversation.id, id, () => live.current)),
    join: () => accessTopic(() => participateTopic(api, conversation, () => live.current)),
  }
}

export function TopicParticipation({
  conversation,
  disabled,
  onJoin,
  active,
}: {
  conversation: ClientConversation
  disabled: boolean
  active: boolean
  onJoin: () => void
}) {
  const [joining, setJoining] = useState(false)
  if (joining && !active) setJoining(false)
  const { colors } = useXGUITheme()
  const { topic } = conversation
  return topic && !topic.archived && conversation.canSend ? (
    <>
      <XGUIButton variant="secondary" disabled={disabled || !active} onPress={() => setJoining(true)}>
        参与话题
      </XGUIButton>
      <XGUIDialog
        open={joining}
        dismissible
        onOpenChange={setJoining}
        title="参与话题？"
        description="参与后话题会出现在消息列表中。发送和已读仍需单独开启。"
        actions={[
          { label: "取消", onPress: () => setJoining(false) },
          {
            label: "确认参与",
            variant: "primary",
            onPress: () => {
              setJoining(false)
              if (active && !disabled) onJoin()
            },
          },
        ]}
      />
    </>
  ) : (
    <View style={{ alignItems: "center", backgroundColor: colors.background1, padding: 18 }}>
      <Text style={{ color: colors.textPlaceholder, fontSize: 14, lineHeight: 21 }}>
        {topic?.archived ? "话题已关闭，无法继续发言" : "当前话题仅可查看"}
      </Text>
    </View>
  )
}
