import CancelCircleIcon from "@hugeicons/core-free-icons/dist/esm/CancelCircleIcon"
import Search01Icon from "@hugeicons/core-free-icons/dist/esm/Search01Icon"
import {
  Pressable,
  StyleSheet,
  View,
  type NativeSyntheticEvent,
  type TextInputSubmitEditingEventData,
} from "react-native"
import { Text, TextInput } from "@/components/mi-sans-text"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"

import { useXGUITheme } from "@/xgui/theme/use-xgui-theme"

type XGUIFilledSearchBarBaseProps = {
  accessibilityLabel?: string
  placeholder?: string
}

type XGUIFilledSearchBarButtonProps = XGUIFilledSearchBarBaseProps & {
  onChangeText?: never
  onPress: () => void
  value?: never
}

type XGUIFilledSearchBarInputProps = XGUIFilledSearchBarBaseProps & {
  autoFocus?: boolean
  clearable?: boolean
  onCancel: () => void
  onChangeText: (value: string) => void
  onPress?: never
  onSubmitEditing?: (
    event: NativeSyntheticEvent<TextInputSubmitEditingEventData>
  ) => void
  value: string
}

export type XGUIFilledSearchBarProps =
  | XGUIFilledSearchBarButtonProps
  | XGUIFilledSearchBarInputProps

function isInputProps(
  props: XGUIFilledSearchBarProps
): props is XGUIFilledSearchBarInputProps {
  return typeof props.onChangeText === "function"
}

export function XGUIFilledSearchBar(props: XGUIFilledSearchBarProps) {
  const { colors } = useXGUITheme()
  const placeholder = props.placeholder ?? "搜索"

  if (isInputProps(props)) {
    return (
      <View
        style={[
          styles.searchBar,
          styles.editableSearchBar,
          { backgroundColor: colors.background0 },
        ]}
      >
        <View style={[styles.form, styles.editableForm, { backgroundColor: colors.background2 }]}>
          <AppIcon icon={Search01Icon} color={colors.textPlaceholder} size={iconSizes.small} />
          <TextInput
            accessibilityLabel={props.accessibilityLabel ?? placeholder}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={props.autoFocus}
            cursorColor={colors.brand}
            onChangeText={props.onChangeText}
            onSubmitEditing={props.onSubmitEditing}
            placeholder={placeholder}
            placeholderTextColor={colors.textPlaceholder}
            returnKeyType="search"
            selectionColor={colors.brand}
            style={[styles.input, { color: colors.textPrimary }]}
            value={props.value}
          />
          {props.clearable !== false && props.value ? (
            <Pressable
              accessibilityLabel="清除搜索内容"
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => props.onChangeText("")}
              style={styles.clearButton}
            >
              <AppIcon icon={CancelCircleIcon} color={colors.textPlaceholder} size={iconSizes.small} />
            </Pressable>
          ) : null}
        </View>
        <Pressable
          accessibilityLabel="取消搜索"
          accessibilityRole="button"
          hitSlop={6}
          onPress={props.onCancel}
        >
          <Text style={[styles.cancel, { color: colors.textPrimary }]}>取消</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <View style={[styles.searchBar, { backgroundColor: colors.background0 }]}>
      <Pressable
        accessibilityLabel={props.accessibilityLabel ?? placeholder}
        accessibilityRole="button"
        onPress={props.onPress}
        style={({ pressed }) => [
          styles.form,
          {
            backgroundColor: pressed
              ? colors.background1
              : colors.background2,
          },
        ]}
      >
        <AppIcon icon={Search01Icon} color={colors.textPlaceholder} size={iconSizes.small} />
        <Text style={[styles.label, { color: colors.textPlaceholder }]}>
          {placeholder}
        </Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  cancel: {
    fontSize: 16,
    lineHeight: 24,
  },
  clearButton: {
    alignItems: "center",
    height: 36,
    justifyContent: "center",
    width: 30,
  },
  editableForm: {
    flex: 1,
    justifyContent: "flex-start",
    paddingLeft: 8,
  },
  editableSearchBar: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
  },
  form: {
    alignItems: "center",
    borderRadius: 6,
    flexDirection: "row",
    height: 36,
    justifyContent: "center",
    minWidth: 0,
  },
  input: {
    flex: 1,
    fontSize: 16,
    height: 36,
    includeFontPadding: false,
    paddingHorizontal: 4,
    paddingVertical: 0,
  },
  label: {
    fontSize: 16,
    lineHeight: 24,
    marginLeft: 4,
  },
  searchBar: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
})
