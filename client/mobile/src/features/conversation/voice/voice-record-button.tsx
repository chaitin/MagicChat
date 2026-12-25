import { useRef } from "react"
import { StyleSheet, View, type GestureResponderEvent } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Text } from "@/components/mi-sans-text"
import type { VoiceMessageRecorderStatus } from "./use-voice-message-recorder"
import { voiceActionAt, type VoiceAction } from "./voice-gesture"
import { useXGUITheme } from "@/xgui"

export function VoiceRecordButton({
  disabled,
  onPressIn,
  onMove,
  onRelease,
  screenHeight,
  screenWidth,
  status,
  transcriptionEnabled,
  waitingForText,
}: {
  disabled: boolean
  onPressIn: () => void
  onMove: (action: VoiceAction) => void
  onRelease: (action: VoiceAction) => void
  screenHeight: number
  screenWidth: number
  status: VoiceMessageRecorderStatus
  transcriptionEnabled: boolean
  waitingForText: boolean
}) {
  const { colors } = useXGUITheme()
  const { bottom } = useSafeAreaInsets()
  const finger = useRef<string | null>(null)
  const ready = !disabled && status === "idle"
  const pressed = status === "recording" || status === "requesting"

  function actionAt({ nativeEvent }: GestureResponderEvent) {
    const { pageX, pageY } = nativeEvent
    return voiceActionAt(pageX, pageY, screenWidth, screenHeight - bottom, transcriptionEnabled)
  }

  function finish(action: VoiceAction) {
    if (finger.current === null) return
    finger.current = null
    onRelease(action)
  }

  // Pressable 的 onPressOut 也可能是触摸被系统夺走，不能用它确认发送。
  return (
    <View
      accessible
      accessibilityHint={transcriptionEnabled ? "松手发送，上滑到左侧取消，右侧转文字" : "松手发送，上滑取消"}
      accessibilityLabel="按住说话"
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onStartShouldSetResponder={() => ready}
      onResponderGrant={({ nativeEvent }) => {
        if (!ready || nativeEvent.touches.length !== 1) return
        finger.current = nativeEvent.identifier
        onPressIn()
      }}
      onResponderStart={({ nativeEvent }) => {
        if (nativeEvent.touches.length > 1) finish("cancel")
      }}
      onResponderMove={(event) => {
        if (finger.current === event.nativeEvent.identifier) onMove(actionAt(event))
      }}
      onResponderRelease={(event) => {
        finish(event.nativeEvent.identifier === finger.current ? actionAt(event) : "cancel")
      }}
      onResponderTerminate={() => finish("cancel")}
      onTouchCancel={() => finish("cancel")}
      style={[styles.pressTarget, pressed && { backgroundColor: colors.background1 }]}
    >
      <Text style={[styles.label, { color: colors.textPrimary }]}>
        {waitingForText ? "正在转文字…" : pressed ? "松手发送" : status === "idle" ? "按住说话" : "正在处理语音…"}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  pressTarget: { alignItems: "center", flex: 1, justifyContent: "center" },
  label: { fontSize: 15, lineHeight: 23 },
})
