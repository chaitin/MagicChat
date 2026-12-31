import ArrowRight01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowRight01Icon"
import Briefcase01Icon from "@hugeicons/core-free-icons/dist/esm/Briefcase01Icon"
import Calendar01Icon from "@hugeicons/core-free-icons/dist/esm/Calendar01Icon"
import CheckmarkSquare02Icon from "@hugeicons/core-free-icons/dist/esm/CheckmarkSquare02Icon"
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon"
import File01Icon from "@hugeicons/core-free-icons/dist/esm/File01Icon"
import Target01Icon from "@hugeicons/core-free-icons/dist/esm/Target01Icon"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { PixelRatio, Pressable, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import type { XGUIColors } from "@/xgui/theme/colors"
import { useXGUITheme } from "@/xgui"

export type OfficeEntryKey = "meetings" | "calendar" | "documents" | "goals" | "projects" | "tasks"

type OfficeEntry = {
  icon: IconData
  key: OfficeEntryKey
  label: string
}

const OFFICE_ENTRIES: OfficeEntry[] = [
  { icon: Briefcase01Icon, key: "projects", label: "项目" },
  { icon: File01Icon, key: "documents", label: "文档" },
  { icon: Video01Icon, key: "meetings", label: "会议" },
  { icon: CheckmarkSquare02Icon, key: "tasks", label: "任务" },
  { icon: Calendar01Icon, key: "calendar", label: "日历" },
  { icon: Target01Icon, key: "goals", label: "目标" },
]
const OFFICE_ENTRY_GROUPS = [
  OFFICE_ENTRIES.slice(0, 1),
  OFFICE_ENTRIES.slice(1),
]
const OFFICE_ROW_HEIGHT = PixelRatio.roundToNearestPixel(60)

export function OfficeView({ onEntry, projectsOnly = false, meetingsEnabled = false }: {
  onEntry: (key: OfficeEntryKey) => void
  projectsOnly?: boolean
  meetingsEnabled?: boolean
}) {
  const { colors } = useXGUITheme()
  return (
    <KeyboardAwareScreen
      contentBackground={colors.background0}
      edges={[]}
      elastic
    >
      <View style={styles.groups}>
        {(projectsOnly ? OFFICE_ENTRY_GROUPS.slice(0, 1) : OFFICE_ENTRY_GROUPS).map((entries) => (
          <View
            key={entries[0]?.key}
            style={{ backgroundColor: colors.background2 }}
          >
            {entries.filter((entry) => entry.key !== "meetings" || meetingsEnabled).map((entry, index, visible) => {
              return (
                <Pressable
                  accessibilityLabel={`打开${entry.label}`}
                  accessibilityRole="button"
                  key={entry.key}
                  onPress={() => onEntry(entry.key)}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor: pressed
                        ? colors.background1
                        : colors.background2,
                    },
                  ]}
                >
                  <View style={styles.icon}>
                    <AppIcon
                      icon={entry.icon}
                      color={getEntryColor(entry.key, colors)}
                      size={iconSizes.list}
                    />
                  </View>
                  <Text style={[styles.label, { color: colors.textPrimary }]}>
                    {entry.label}
                  </Text>
                  <AppIcon
                    icon={ArrowRight01Icon}
                    color={colors.textPlaceholder}
                    size={iconSizes.chevron}
                  />
                  {index < visible.length - 1 ? (
                    <View
                      pointerEvents="none"
                      style={[
                        styles.separator,
                        { backgroundColor: colors.separator },
                      ]}
                    />
                  ) : null}
                </Pressable>
              )
            })}
          </View>
        ))}
      </View>
    </KeyboardAwareScreen>
  )
}

function getEntryColor(key: OfficeEntryKey, colors: XGUIColors) {
  if (key === "projects") return colors.brand
  if (key === "documents") return colors.blue
  if (key === "meetings") return colors.brand
  if (key === "tasks") return colors.indigo
  if (key === "calendar") return colors.yellow
  return colors.destructive
}

const styles = StyleSheet.create({
  groups: {
    gap: 8,
    paddingTop: 8,
  },
  icon: {
    alignItems: "center",
    height: 32,
    justifyContent: "center",
    marginRight: 12,
    width: 32,
  },
  label: {
    flex: 1,
    fontSize: 16,
    lineHeight: 24,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    height: OFFICE_ROW_HEIGHT,
    paddingHorizontal: 16,
    position: "relative",
  },
  separator: {
    bottom: StyleSheet.hairlineWidth,
    height: StyleSheet.hairlineWidth,
    left: 60,
    position: "absolute",
    right: 16,
  },
})
