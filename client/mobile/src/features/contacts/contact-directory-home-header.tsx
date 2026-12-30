import GlobalIcon from "@hugeicons/core-free-icons/dist/esm/GlobalIcon"
import GridViewIcon from "@hugeicons/core-free-icons/dist/esm/GridViewIcon"
import Robot01Icon from "@hugeicons/core-free-icons/dist/esm/Robot01Icon"
import UserGroupIcon from "@hugeicons/core-free-icons/dist/esm/UserGroupIcon"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { Pressable, StyleSheet, View } from "react-native"

import { ListItemContent } from "@/components/lists/list-item-content"
import type { DirectoryCategory } from "@/features/contacts/contact-directory-model"
import type { XGUIColors } from "@/xgui/theme/colors"
import {
  XGUIFilledSearchBar,
  useXGUITheme,
} from "@/xgui"

export type ContactDirectoryHomeEntry = {
  category: DirectoryCategory
  count: number
  label: string
}

export function ContactDirectoryHomeHeader({
  entries,
  showCounts = true,
  onEntryPress,
  onSearchPress,
}: {
  entries: ContactDirectoryHomeEntry[]
  showCounts?: boolean
  onEntryPress: (category: DirectoryCategory) => void
  onSearchPress: () => void
}) {
  const { colors } = useXGUITheme()

  return (
    <View>
      <XGUIFilledSearchBar
        accessibilityLabel="搜索联系人、应用和群组"
        onPress={onSearchPress}
      />
      <View style={{ backgroundColor: colors.background2 }}>
        {entries.map((entry, index) => {
          const glyph = getEntryIcon(entry.category)
          const iconBackgroundColor = getEntryColor(entry.category, colors)

          return (
            <Pressable
              accessibilityLabel={`打开${entry.label}`}
              accessibilityRole="button"
              key={entry.category}
              onPress={() => onEntryPress(entry.category)}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed
                    ? colors.background1
                    : colors.background2,
                },
              ]}
            >
              <View style={styles.iconSlot}>
                <View
                  style={[
                    styles.iconBackground,
                    { backgroundColor: iconBackgroundColor },
                  ]}
                >
                  <AppIcon
                    icon={glyph}
                    color="#FFFFFF"
                    size={iconSizes.list}
                  />
                </View>
              </View>
              <View style={styles.entryContent}>
                <ListItemContent
                  subtitle={showCounts ? `${entry.count} 个` : ""}
                  title={entry.label}
                />
              </View>
              {index < entries.length - 1 ? (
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
      <View style={[styles.contactGap, { backgroundColor: colors.background0 }]} />
    </View>
  )
}

function getEntryIcon(category: DirectoryCategory): IconData {
  if (category === "my-apps") return Robot01Icon
  if (category === "all-apps") return GridViewIcon
  if (category === "joined-groups") return UserGroupIcon
  return GlobalIcon
}

function getEntryColor(category: DirectoryCategory, colors: XGUIColors) {
  if (category === "my-apps") return colors.brand
  if (category === "all-apps") return colors.indigo
  if (category === "joined-groups") return colors.yellow
  return colors.blue
}

const styles = StyleSheet.create({
  contactGap: {
    height: 8,
  },
  entryContent: {
    flex: 1,
    minWidth: 0,
  },
  iconBackground: {
    alignItems: "center",
    borderRadius: 8,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  iconSlot: {
    alignItems: "center",
    marginRight: 10,
    width: 44,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    height: 64,
    paddingHorizontal: 16,
    position: "relative",
  },
  separator: {
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    left: 68,
    position: "absolute",
    right: 16,
  },
})
