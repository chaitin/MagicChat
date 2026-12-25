import AlertCircleIcon from "@hugeicons/core-free-icons/dist/esm/AlertCircleIcon"
import Cancel01Icon from "@hugeicons/core-free-icons/dist/esm/Cancel01Icon"
import type { ReactNode } from "react"
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { Text } from "@/components/mi-sans-text"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"

import type { XGUIColors } from "@/xgui/theme/colors"
import { useXGUITheme } from "@/xgui/theme/use-xgui-theme"

export type XGUIInformationBarVariant =
  | "tips-strong"
  | "tips-weak"
  | "warn-no-color"
  | "warn-strong"
  | "warn-weak"

export type XGUIInformationBarProps = {
  actionAccessibilityLabel?: string
  actionIcon?: (color: string) => ReactNode
  actionLabel?: string
  floating?: boolean
  message: string
  onActionPress?: () => void
  onClose?: () => void
  showIcon?: boolean
  style?: StyleProp<ViewStyle>
  variant?: XGUIInformationBarVariant
}

export function XGUIInformationBar({
  actionAccessibilityLabel,
  actionIcon,
  actionLabel,
  floating = true,
  message,
  onActionPress,
  onClose,
  showIcon = true,
  style,
  variant = "warn-strong",
}: XGUIInformationBarProps) {
  const { colors } = useXGUITheme()
  const variantColors = resolveInformationBarColors(variant, colors)
  const hasAction = Boolean((actionIcon || actionLabel) && onActionPress)
  const hasFooter = hasAction || Boolean(onClose)

  return (
    <View
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
      style={[
        styles.bar,
        floating && styles.floating,
        { backgroundColor: variantColors.background },
        style,
      ]}
    >
      {showIcon ? (
        <View style={styles.header}>
          <AppIcon icon={AlertCircleIcon} color={variantColors.icon} size={iconSizes.small} />
        </View>
      ) : null}
      <Text
        style={[
          styles.message,
          !showIcon && !hasFooter && styles.centeredMessage,
          { color: variantColors.foreground },
        ]}
      >
        {message}
      </Text>
      {hasFooter ? (
        <View style={styles.footer}>
          {hasAction ? (
            <Pressable
              accessibilityLabel={actionAccessibilityLabel}
              accessibilityRole={actionIcon ? "button" : "link"}
              onPress={onActionPress}
              style={({ pressed }) => [
                styles.action,
                { opacity: pressed ? 0.5 : 1 },
              ]}
            >
              {actionIcon ? (
                actionIcon(variantColors.link)
              ) : (
                <Text
                  style={[
                    styles.actionText,
                    { color: variantColors.link },
                  ]}
                >
                  {actionLabel}
                </Text>
              )}
            </Pressable>
          ) : null}
          {onClose ? (
            <Pressable
              accessibilityLabel="关闭"
              accessibilityRole="button"
              hitSlop={8}
              onPress={onClose}
              style={styles.closeButton}
            >
              {({ pressed }) => (
                <View style={{ opacity: pressed ? 0.5 : 1 }}>
                  <AppIcon icon={Cancel01Icon} color={variantColors.foreground} size={iconSizes.small} />
                </View>
              )}
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

function resolveInformationBarColors(
  variant: XGUIInformationBarVariant,
  colors: XGUIColors
) {
  switch (variant) {
    case "warn-weak":
      return {
        background: colors.informationBarWarnWeakBackground,
        foreground: colors.textSecondary,
        icon: colors.destructive,
        link: colors.link,
      }
    case "warn-no-color":
      return {
        background: colors.textPlaceholder,
        foreground: "#FFFFFF",
        icon: "#FFFFFF",
        link: "#FFFFFF",
      }
    case "tips-strong":
      return {
        background: colors.informationBarTipsStrongBackground,
        foreground: "#FFFFFF",
        icon: "#FFFFFF",
        link: "#FFFFFF",
      }
    case "tips-weak":
      return {
        background: colors.background1,
        foreground: colors.textSecondary,
        icon: colors.textSecondary,
        link: colors.link,
      }
    case "warn-strong":
      return {
        background: colors.destructive,
        foreground: "#FFFFFF",
        icon: "#FFFFFF",
        link: "#FFFFFF",
      }
  }
}

const styles = StyleSheet.create({
  action: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 24,
    minWidth: 24,
  },
  actionText: {
    fontSize: 14,
    lineHeight: 20,
  },
  bar: {
    alignItems: "center",
    borderRadius: 8,
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  centeredMessage: {
    textAlign: "center",
  },
  closeButton: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    marginLeft: 8,
    width: 24,
  },
  footer: {
    alignItems: "center",
    flexDirection: "row",
  },
  floating: {
    left: 8,
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 5500,
  },
  header: {
    marginRight: 8,
  },
  message: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    minWidth: 0,
  },
})
