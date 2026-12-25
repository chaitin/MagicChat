import AudioWave01Icon from "@hugeicons/core-free-icons/dist/esm/AudioWave01Icon"
import { StyleSheet, View, useWindowDimensions } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { AppIcon } from "@/components/icons/app-icon"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import { XGUIOverlay } from "@/xgui/components/xgui-overlay-host"
import { VOICE_ACTION_BOTTOM, type VoiceAction } from "./voice-gesture"
import type { VoiceMessageRecorderStatus } from "./use-voice-message-recorder"

const prompts = { voice: "松手发送", cancel: "松手取消", text: "松手转文字" }

export function MessageVoiceGestureOverlay({
  transcriptionEnabled,
  target,
  status,
  transcript,
}: {
  transcriptionEnabled: boolean
  target: VoiceAction | null
  status: VoiceMessageRecorderStatus
  transcript: string
}) {
  const { colors } = useXGUITheme()
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  if (!target) return null

  const arcSize = width * 1.62
  const cancel = target === "cancel"
  const preview = transcript.trim() || (status === "requesting" ? "正在准备录音…" : "正在录音…")
  const actionsBottom = VOICE_ACTION_BOTTOM + insets.bottom
  const lines = Math.max(1, Math.min(8, Math.floor((height - insets.top - actionsBottom - 190) / 24)))

  return (
    <XGUIOverlay priority={100_000}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop]}>
        <View style={[styles.center, { paddingTop: insets.top, paddingBottom: actionsBottom + 64 }]}>
          <View style={[styles.bubble, { backgroundColor: cancel ? colors.destructive : colors.brand }]}>
            <Text numberOfLines={lines} ellipsizeMode="head" style={[styles.transcript, { color: cancel ? "white" : "#161616" }]}>
              {preview}
            </Text>
          </View>
          <Text style={styles.prompt}>{prompts[target]}</Text>
        </View>
        <View style={[styles.targets, { bottom: actionsBottom }]}>
          <View style={[styles.target, cancel && { backgroundColor: colors.destructive }]}>
            <Text style={styles.label}>取消</Text>
          </View>
          {transcriptionEnabled ? (
            <View style={[styles.target, target === "text" && { backgroundColor: colors.brand }]}>
              <Text style={styles.label}>转文字</Text>
            </View>
          ) : null}
        </View>
        <View style={[styles.arc, {
          borderRadius: arcSize / 2,
          bottom: VOICE_ACTION_BOTTOM - 16 + insets.bottom - arcSize,
          height: arcSize,
          left: (width - arcSize) / 2,
          width: arcSize,
        }]} />
        <View style={[styles.wave, { bottom: insets.bottom + 28 }]}>
          <AppIcon icon={AudioWave01Icon} color="#232323" size={32} strokeWidth={2} />
        </View>
      </View>
    </XGUIOverlay>
  )
}

const styles = StyleSheet.create({
  backdrop: { backgroundColor: "rgba(18,18,18,0.76)", overflow: "hidden" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  bubble: { borderRadius: 22, maxWidth: 500, paddingHorizontal: 24, paddingVertical: 17 },
  transcript: { fontSize: 16, lineHeight: 24, fontWeight: "500" },
  prompt: { marginTop: 14, color: "white", fontSize: 15, lineHeight: 22 },
  targets: { position: "absolute", left: 12, right: 12, flexDirection: "row", gap: 14 },
  target: { flex: 1, alignItems: "center", justifyContent: "center", height: 64, borderRadius: 32, backgroundColor: "#606060" },
  label: { color: "white", fontSize: 16, fontWeight: "600", lineHeight: 24 },
  arc: { position: "absolute", backgroundColor: "#E3E3E3", borderColor: "#FFFFFF", borderWidth: 1 },
  wave: { position: "absolute", left: 0, right: 0, alignItems: "center" },
})
