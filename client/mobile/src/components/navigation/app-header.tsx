import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import Menu01Icon from "@hugeicons/core-free-icons/dist/esm/Menu01Icon"
import type { ComponentProps, ReactNode, Ref } from "react"
import { StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { CompactIconButton } from "@/components/buttons/compact-icon-button"
import { ConnectionTitle } from "@/components/navigation/connection-title"
import { useXGUITheme } from "@/xgui"

export const APP_HEADER_HEIGHT = 44

export type HeaderAction = {
  buttonRef?: Ref<View>
  icon: ComponentProps<typeof CompactIconButton>["icon"]
  iconColor?: string
  label: string
  onPress: () => void
}

export function AppHeader({
  actions = [],
  backAccessory,
  headerAction,
  onBackPress,
  onMenuPress,
  sideWidth = 72,
  title,
  titleFontSize,
  safeArea = true,
}: {
  actions?: HeaderAction[]
  backAccessory?: ReactNode
  headerAction?: ReactNode
  onBackPress?: () => void
  onMenuPress?: () => void
  sideWidth?: number
  title: string
  titleFontSize?: number
  safeArea?: boolean
}) {
  const insets = useSafeAreaInsets()
  const { colors } = useXGUITheme()

  return (
    <View style={{ backgroundColor: colors.background0, paddingTop: safeArea ? insets.top : 0 }}>
      <View style={styles.header}>
        <View style={[styles.leading, { width: sideWidth }]}>
          {onBackPress ? (
            <CompactIconButton
              accessibilityLabel="返回"
              icon={ArrowLeft01Icon}
              iconColor={colors.textPrimary}
              onPress={onBackPress}
            />
          ) : onMenuPress ? (
            <CompactIconButton
              accessibilityLabel="打开菜单"
              icon={Menu01Icon}
              onPress={onMenuPress}
            />
          ) : null}
          {onBackPress ? backAccessory : null}
        </View>

        <View style={styles.titleRow}>
          <ConnectionTitle color={colors.textPrimary} fontSize={titleFontSize ?? 16}>
            <Text
              numberOfLines={1}
              style={{
                color: colors.textPrimary,
                flex: 1,
                fontSize: titleFontSize ?? 16,
                lineHeight: Math.max(24, (titleFontSize ?? 16) + 4),
                textAlign: "center",
              }}
            >
              {title}
            </Text>
          </ConnectionTitle>
        </View>

        <View style={[styles.actions, { width: sideWidth }]}>
          {headerAction ?? actions.slice(0, 2).map((action) => (
            <CompactIconButton
              accessibilityLabel={action.label}
              buttonRef={action.buttonRef}
              icon={action.icon}
              iconColor={action.iconColor}
              key={action.label}
              onPress={action.onPress}
            />
          ))}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    alignItems: "center",
    flexDirection: "row",
    height: APP_HEADER_HEIGHT,
    paddingHorizontal: 13,
  },
  leading: {
    alignItems: "center",
    flexDirection: "row",
    gap: 2,
  },
  titleRow: { alignItems: "center", flex: 1, flexDirection: "row", justifyContent: "center", minWidth: 0 },
  actions: {
    flexDirection: "row",
    gap: 2,
    justifyContent: "flex-end",
  },
})
