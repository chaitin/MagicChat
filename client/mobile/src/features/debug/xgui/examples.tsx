import type { ReactNode } from "react"
import { View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"

export function Example({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useXGUITheme()
  return (
    <View style={{ marginHorizontal: 16, marginTop: 16, gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: colors.textSecondary, fontSize: 14 }}>{title}</Text>
      <View style={{ backgroundColor: colors.background2, borderRadius: 12, padding: 16, gap: 14 }}>
        {children}
      </View>
    </View>
  )
}

export function Row({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>{children}</View>
}

export function Note({ children }: { children: ReactNode }) {
  const { colors } = useXGUITheme()
  return <Text style={{ color: colors.textSecondary, fontSize: 14, lineHeight: 21 }}>{children}</Text>
}
