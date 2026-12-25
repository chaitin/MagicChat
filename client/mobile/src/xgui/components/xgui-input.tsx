import CancelCircleIcon from "@hugeicons/core-free-icons/dist/esm/CancelCircleIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import type { ForwardedRef, ReactNode } from "react"
import { forwardRef, useRef } from "react"
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type TextInput as NativeTextInput,
  type TextInputProps,
  type ViewStyle,
} from "react-native"
import { Text, TextInput } from "@/components/mi-sans-text"

import { useXGUITheme } from "@/xgui/theme/use-xgui-theme"

export type XGUIInputProps = Omit<
  TextInputProps,
  "placeholderTextColor" | "selectionColor"
> & {
  containerStyle?: StyleProp<ViewStyle>
  clearable?: boolean
  disabled?: boolean
  separator?: boolean
  trailing?: ReactNode
} & (
  | { label: string; variant?: "form" }
  | { label?: never; variant: "composer" }
)

export const XGUIInput = forwardRef<NativeTextInput, XGUIInputProps>(
  function XGUIInput(
    {
      clearable = false,
      containerStyle,
      disabled = false,
      editable,
      label,
      onChangeText,
      separator = false,
      style,
      trailing,
      value,
      variant = "form",
      ...textInputProps
    },
    ref
  ) {
    const { colors } = useXGUITheme()
    const inputRef = useRef<NativeTextInput>(null)
    const isComposer = variant === "composer"
    const showClear =
      !isComposer &&
      clearable &&
      !disabled &&
      editable !== false &&
      typeof value === "string" &&
      value.length > 0

    return (
      <View
        style={[
          isComposer ? styles.composerCell : styles.cell,
          !isComposer && { backgroundColor: colors.background2 },
          containerStyle,
        ]}
      >
        {!isComposer ? (
          <Text style={[styles.label, { color: colors.textPrimary }]}>{label}</Text>
        ) : null}
        <TextInput
          {...textInputProps}
          cursorColor={colors.brand}
          editable={disabled ? false : editable}
          onChangeText={onChangeText}
          placeholderTextColor={colors.textPlaceholder}
          ref={(instance) => {
            inputRef.current = instance
            assignForwardedRef(ref, instance)
          }}
          selectionColor={colors.brand}
          style={[
            isComposer ? styles.composerInput : styles.input,
            {
              color: disabled ? colors.textSecondary : colors.textPrimary,
            },
            style,
          ]}
          value={value}
        />
        {showClear ? (
          <Pressable
            accessibilityLabel={`清空${label}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => {
              onChangeText?.("")
              inputRef.current?.focus()
            }}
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
        {trailing}
        {separator ? (
          <View
            pointerEvents="none"
            style={[styles.separator, { backgroundColor: colors.separator }]}
          />
        ) : null}
      </View>
    )
  }
)

function assignForwardedRef(
  ref: ForwardedRef<NativeTextInput>,
  instance: NativeTextInput | null
) {
  if (typeof ref === "function") {
    ref(instance)
  } else if (ref) {
    ref.current = instance
  }
}

const styles = StyleSheet.create({
  clearButton: {
    alignItems: "center",
    height: 40,
    justifyContent: "center",
    marginLeft: 8,
    width: 28,
  },
  cell: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 56,
    paddingHorizontal: 16,
    position: "relative",
    width: "100%",
  },
  composerCell: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    height: "100%",
    width: "100%",
  },
  composerInput: {
    flex: 1,
    height: "100%",
    paddingVertical: 0,
  },
  input: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
    minHeight: 56,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  label: {
    fontSize: 16,
    lineHeight: 24,
    paddingRight: 12,
    width: 80,
  },
  separator: {
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    left: 16,
    position: "absolute",
    right: 16,
  },
})
