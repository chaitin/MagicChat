import CancelCircleIcon from "@hugeicons/core-free-icons/dist/esm/CancelCircleIcon"
import CheckIcon from "@hugeicons/core-free-icons/dist/esm/CheckIcon"
import Search01Icon from "@hugeicons/core-free-icons/dist/esm/Search01Icon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import type { ReactNode } from "react"
import {
  Pressable,
  StyleSheet,
  View,
} from "react-native"
import { Text, TextInput } from "@/components/mi-sans-text"

import { useXGUITheme } from "@/xgui"

export function HalfScreenSearchInput({
  autoFocus = false,
  onChangeText,
  placeholder,
  value,
}: {
  autoFocus?: boolean
  onChangeText: (value: string) => void
  placeholder: string
  value: string
}) {
  const { colors } = useXGUITheme()

  return (
    <View
      style={[styles.searchContainer, { backgroundColor: colors.background1 }]}
    >
      <AppIcon icon={Search01Icon} color={colors.textPlaceholder} size={iconSizes.small} />
      <TextInput
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        cursorColor={colors.brand}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textPlaceholder}
        returnKeyType="search"
        selectionColor={colors.brand}
        style={[styles.searchInput, { color: colors.textPrimary }]}
        value={value}
      />
      {value ? (
        <Pressable
          accessibilityLabel="清空搜索内容"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => onChangeText("")}
          style={styles.clearButton}
        >
          {({ pressed }) => (
            <AppIcon
              icon={CancelCircleIcon}
              color={pressed ? colors.textSecondary : colors.textPlaceholder}
              size={iconSizes.small}
            />
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

export function HalfScreenSelectionRow({
  accessibilityLabel,
  checkbox = false,
  checkboxPosition = "start",
  leading,
  onPress,
  selected,
  title,
  trailing,
  value,
}: {
  accessibilityLabel?: string
  checkbox?: boolean
  checkboxPosition?: "start" | "end"
  leading?: ReactNode
  onPress: () => void
  selected?: boolean
  title: string
  trailing?: ReactNode
  value?: string
}) {
  const { colors } = useXGUITheme()
  const checkboxContent = checkbox ? (
    <View style={[
      styles.checkbox,
      checkboxPosition === "end" && { marginLeft: 12, marginRight: 0 },
      selected ? { backgroundColor: colors.brand } : { borderColor: colors.foreground3, borderWidth: 1 },
    ]}>
      {selected ? <AppIcon icon={CheckIcon} color="#FFFFFF" size={13} strokeWidth={2.4} /> : null}
    </View>
  ) : null

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityRole={checkbox ? "checkbox" : "button"}
      accessibilityState={checkbox ? { checked: Boolean(selected) } : { selected }}
      onPress={onPress}
    >
      {({ pressed }) => (
        <View
          style={[
            styles.row,
            {
              backgroundColor: pressed
                ? colors.background1
                : colors.background2,
            },
          ]}
        >
          {checkboxPosition === "start" ? checkboxContent : null}
          {leading ? <View style={styles.leading}>{leading}</View> : null}
          <Text
            numberOfLines={1}
            style={[styles.title, { color: colors.textPrimary }]}
          >
            {title}
          </Text>
          {value ? (
            <Text
              numberOfLines={1}
              style={[styles.value, { color: colors.textSecondary }]}
            >
              {value}
            </Text>
          ) : null}
          {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
          {checkboxPosition === "end" ? checkboxContent : null}
          <View
            pointerEvents="none"
            style={[
              styles.separator,
              { backgroundColor: colors.separator },
            ]}
          />
        </View>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  checkbox: {
    alignItems: "center",
    borderRadius: 10,
    height: 20,
    justifyContent: "center",
    marginRight: 12,
    width: 20,
  },
  clearButton: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 36,
  },
  leading: {
    marginRight: 12,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    height: 56,
    paddingHorizontal: 16,
    position: "relative",
  },
  searchContainer: {
    alignItems: "center",
    borderRadius: 6,
    flexDirection: "row",
    height: 44,
    marginBottom: 10,
    marginHorizontal: 16,
    paddingLeft: 12,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    height: 44,
    lineHeight: 22,
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  separator: {
    bottom: StyleSheet.hairlineWidth,
    height: StyleSheet.hairlineWidth,
    left: 16,
    position: "absolute",
    right: 16,
  },
  title: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
  },
  trailing: {
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 10,
  },
  value: {
    fontSize: 13,
    lineHeight: 18,
    marginLeft: 10,
    maxWidth: "30%",
  },
})
