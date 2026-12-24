import { ScrollView, StyleSheet, View } from "react-native"
import type { ServerTarget } from "@/core/server-target"
import { type EntityProfile, type EntityType } from "@/domain/entities/entity-profile"
import { EntityDetailAvatar } from "@/features/entity-details/entity-detail-avatar"
import { EntityDetailFields } from "@/features/entity-details/entity-detail-fields"
import { XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"

export function EntityProfileView({
  profile, server, onAvatarPress, children,
}: React.PropsWithChildren<{
  profile: EntityProfile
  server: ServerTarget
  onAvatarPress?: () => void
}>) {
  const { colors } = useXGUITheme()
  return (
    <ScrollView contentContainerStyle={styles.scrollContent} style={{ backgroundColor: colors.background0 }}>
      <View style={styles.content}>
        <XGUIList>
          <XGUIListItem
            description={getProfileDescription(profile)}
            descriptionFontSize={16}
            descriptionNumberOfLines={3}
            leading={<EntityDetailAvatar onPress={onAvatarPress} profile={profile} server={server} />}
            minHeight={60}
            title={profile.displayName}
            titleFontSize={18}
            titleNumberOfLines={2}
          />
        </XGUIList>
        <EntityDetailFields profile={profile} />
        {children}
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  content: {
    alignSelf: "center",
    maxWidth: 440,
    width: "100%",
  },
  scrollContent: {
    paddingBottom: 24,
  },
})

function getProfileDescription(profile: EntityProfile) {
  if (profile.type === "user") return "用户资料"
  if (profile.type === "group") return "群聊资料"
  return profile.description.trim() || "应用资料"
}

export function getPageTitle(type: EntityType | null) {
  if (type === "app") return "应用详情"
  if (type === "group") return "群组详情"
  return "联系人详情"
}
