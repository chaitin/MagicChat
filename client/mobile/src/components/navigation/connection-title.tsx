import { createContext, useContext, type ReactNode } from "react"
import { StyleSheet, View, type TextStyle } from "react-native"

import { Text } from "@/components/mi-sans-text"
import { XGUILoadingIcon } from "@/xgui/components/xgui-loading-icon"

const titles = {
  connecting: "正在连接",
  disconnected: "连接已断开",
  noNetwork: "网络已断开",
  reconnecting: "正在重连",
  syncing: "正在同步",
  syncDelayed: "同步未完成",
} as const
export type ConnectionPhase = keyof typeof titles | null
// 只接收显示状态，不给独立运行时伪造普通版的实时连接和操作接口。
export const ConnectionRecovery = createContext<ConnectionPhase>(null)

export function ConnectionTitle({
  children,
  color,
  fontSize = 16,
  fontWeight,
  lineHeight,
}: {
  children?: ReactNode
  color: string
  fontSize?: number
  fontWeight?: TextStyle["fontWeight"]
  lineHeight?: number
}) {
  const phase = useContext(ConnectionRecovery)
  if (!phase) return children
  const label = titles[phase]
  const busy = phase === "connecting" || phase === "reconnecting" || phase === "syncing"

  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      accessibilityRole="header"
      accessibilityState={{ busy }}
      style={styles.row}
    >
      {busy ? <XGUILoadingIcon color={color} size={16} /> : null}
      <Text numberOfLines={1} style={{ color, flexShrink: 1, fontSize, fontWeight, lineHeight: lineHeight ?? Math.max(24, fontSize + 4) }}>
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { alignItems: "center", flexDirection: "row", gap: 7, justifyContent: "center", minWidth: 0 },
})
