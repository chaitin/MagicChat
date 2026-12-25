import { type ReactNode } from "react"
import { View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { XGUIFilledSearchBar, useXGUITheme } from "@/xgui"

export function SearchView({ keyword, onChange, onCancel, placeholder, children }: {
  keyword: string
  onChange: (value: string) => void
  onCancel: () => void
  placeholder?: string
  children: ReactNode
}) {
  const insets = useSafeAreaInsets()
  const { colors } = useXGUITheme()
  return (
    <KeyboardAwareScreen
      contentBackground={colors.background0}
      edges={[]}
      scrollable={false}
    >
      <View style={{ backgroundColor: colors.background0, paddingTop: insets.top }}>
        <XGUIFilledSearchBar
          accessibilityLabel={placeholder ?? "搜索通讯录和聊天记录"}
          placeholder={placeholder}
          autoFocus
          clearable={false}
          onCancel={onCancel}
          onChangeText={onChange}
          value={keyword}
        />
      </View>

      <View
        style={{
          backgroundColor: colors.background0,
          flex: 1,
          minHeight: 0,
          paddingBottom: insets.bottom,
        }}
      >
        {children}
      </View>
    </KeyboardAwareScreen>
  )
}
