import { Redirect, useLocalSearchParams, type Href } from "expo-router"
import { StyleSheet, View } from "react-native"
import { DebugList } from "@/features/debug/debug-list"
import { sessionRoute } from "@/navigation/runtime-route"
import { XGUIListItem, useXGUITheme, xguiColors } from "@/xgui"

function formatRgb(color: string) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color.replace(/,\s*/g, ", ")
  const channels = [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16))
  return "rgb(" + channels.join(", ") + ")"
}

export default sessionRoute(function ThemePaletteRoute() {
  const { scheme } = useLocalSearchParams<{ scheme: string }>()
  const { colors } = useXGUITheme()
  if (scheme !== "light" && scheme !== "dark") return <Redirect href={"/debug/theme-colors" as Href} />

  const palette = xguiColors[scheme]
  return (
    <DebugList title={scheme === "light" ? "明亮" : "黑暗"} backTo="/debug/theme-colors">
      {Object.entries(palette).map(([name, color], index) => {
        const rgb = formatRgb(color)
        return (
          <XGUIListItem
            key={name}
            title={name}
            titleNumberOfLines={0}
            description={rgb}
            descriptionFontSize={14}
            descriptionNumberOfLines={0}
            accessibilityLabel={name + "，" + rgb}
            separator={index > 0}
            trailing={
              // 半透明颜色以所选主题的列表底色为衬底，不受当前应用主题影响。
              <View style={[styles.swatch, { backgroundColor: palette.background2, borderColor: colors.textPlaceholder }]}>
                <View style={{ flex: 1, backgroundColor: color }} />
              </View>
            }
          />
        )
      })}
    </DebugList>
  )
})

const styles = StyleSheet.create({
  swatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
})
