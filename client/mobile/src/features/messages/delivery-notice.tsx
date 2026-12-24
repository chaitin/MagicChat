import { useEffect, useRef, useState } from "react"
import { Alert, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { XGUIButton, useXGUITheme } from "@/xgui"
import type { SDKClient } from "@/adapters/sdk/contracts"
import type { TextState } from "@/features/conversation/composer/text-session"
import { pendingSummary, queueDescription } from "@/application/delivery/outbox"
import { useOutboxError, useAccountControls } from "@/providers/sdk-workspace"

export function DeliveryNotice() {
  const sdk = useAccountControls()
  const outboxError = useOutboxError()
  const { colors } = useXGUITheme()
  if (!sdk?.session || (!sdk.localOnly && !outboxError)) return null
  return (
    <View style={{ gap: 6, padding: 10, backgroundColor: colors.background1 }}>
      {sdk.localOnly ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>
          当前仅查看本地记录，联网后自动验证身份。
        </Text>
      ) : null}
      {outboxError ? (
        <>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive }}>
            待发队列读写失败。请检查存储空间，勿重新发送。恢复存储后请重新打开应用，以恢复原队列。
            {sdk.status}
          </Text>
          <XGUIButton
            variant="secondary"
            size="mini"
            disabled={sdk.busy}
            onPress={() => void sdk.inspectOutbox()}
          >
            检查待发队列
          </XGUIButton>
        </>
      ) : null}
    </View>
  )
}

export function ReviewSend({
  client,
  conversationId,
  state,
  resolve,
}: {
  client: { messages: Pick<SDKClient["messages"], "pending"> }
  conversationId: string
  state: TextState
  resolve: (restore: boolean) => void
}) {
  const { colors } = useXGUITheme()
  const live = useRef(false)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  async function check() {
    if (checking) return
    setChecking(true)
    try {
      const count = await pendingSummary(client.messages, conversationId)
      if (!live.current) return
      const restore = state.review === "text"
      const canRestore = restore && !count.waiting && !count.failed && !count.limited
      Alert.alert(
        "核对发送结果",
        queueDescription(count) + "队列不包含已送达的消息，请同时检查聊天记录。失败消息请在原气泡重试。",
        [
          { text: "返回核对", style: "cancel" },
          ...(canRestore
            ? [
                {
                  text: "确认未发送，恢复编辑",
                  onPress: () => {
                    if (live.current) resolve(true)
                  },
                },
              ]
            : []),
          {
            text: restore ? "清除这条草稿" : "我已核对",
            onPress: () => {
              if (live.current) resolve(false)
            },
          },
        ],
      )
    } catch {
      if (live.current) Alert.alert("暂时无法读取待发队列，请检查存储后重试。")
    } finally {
      if (live.current) setChecking(false)
    }
  }
  return (
    <View style={{ padding: 10, gap: 6 }}>
      <Text numberOfLines={3} style={{ color: colors.textSecondary }}>
        {state.review === "text"
          ? state.value
          : state.review === "transcript"
            ? "待核对：转写文字"
            : "待核对：语音或附件"}
      </Text>
      <XGUIButton disabled={checking} variant="secondary" onPress={() => void check()}>
        核对发送结果
      </XGUIButton>
    </View>
  )
}
