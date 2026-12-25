import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes, iconStroke } from "@/components/icons/icon-metrics"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { XGUIBadge } from "@/xgui/components/xgui-badge"
import { useXGUITheme } from "@/xgui/theme/use-xgui-theme"

export type XGUITabbarProps = {
  children: ReactNode
}

export type XGUITabbarItemProps = {
  active?: boolean
  accessibilityLabel?: string
  icon: IconData
  label: string
  onPress: () => void
  unreadCount?: number
}

export function XGUITabbar({ children }: XGUITabbarProps) {
  const insets = useSafeAreaInsets()
  const { colors } = useXGUITheme()

  return (
    <View
      style={[
        styles.tabbar,
        {
          backgroundColor: colors.background1,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      {children}
    </View>
  )
}

export function XGUITabbarItem({
  active = false,
  accessibilityLabel,
  icon,
  label,
  onPress,
  unreadCount = 0,
}: XGUITabbarItemProps) {
  const { colors } = useXGUITheme()
  const color = active ? colors.brand : colors.textPrimary
  const resolvedAccessibilityLabel =
    unreadCount > 0
      ? `${accessibilityLabel ?? label}，${unreadCount} 条未读消息`
      : accessibilityLabel ?? label

  return (
    <Pressable
      accessibilityLabel={resolvedAccessibilityLabel}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={styles.item}
    >
      <View style={styles.icon}>
        <AppIcon icon={icon} color={color} size={iconSizes.tab} strokeWidth={active ? iconStroke.activeTab : iconStroke.normal} />
        <XGUIBadge count={unreadCount} style={styles.badge} />
      </View>
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          { color: active ? colors.brand : colors.textPrimary },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    right: -8,
    top: -1,
  },
  icon: {
    alignItems: "center",
    height: 26,
    justifyContent: "center",
    width: 30,
  },
  item: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    paddingBottom: 6,
    paddingTop: 8,
  },
  label: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
  },
  tabbar: {
    flexDirection: "row",
    position: "relative",
    zIndex: 500,
  },
})
