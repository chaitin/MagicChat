import PhoneIcon from "@hugeicons/core-free-icons/dist/esm/PhoneIcon"
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon"
import Calendar01Icon from "@hugeicons/core-free-icons/dist/esm/Calendar01Icon"
import Login03Icon from "@hugeicons/core-free-icons/dist/esm/Login03Icon"
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowUpRight01Icon"
import { Pressable, ScrollView, View, useWindowDimensions } from "react-native"
import { useRouter } from "expo-router"
import { AppHeader } from "@/components/navigation/app-header"
import { AppIcon } from "@/components/icons/app-icon"
import { ScalableText as Text } from "@/components/mi-sans-text"
import { useXGUITheme } from "@/xgui"
import {
  meetingHomeActions,
  type MeetingHomeAction,
} from "../../../../shared/meeting-home"
import { useRTCModuleActions } from "./rtc-provider"

const icons = {
  phone: PhoneIcon,
  video: Video01Icon,
  calendar: Calendar01Icon,
  join: Login03Icon,
}
export function MeetingsScreen() {
  const router = useRouter()
  const meeting = useRTCModuleActions()
  return (
    <MeetingsView
      enabled={Boolean(meeting)}
      onBack={() => router.back()}
      onAction={(action) => meeting?.openAction(action)}
    />
  )
}

export function MeetingsView({
  enabled,
  onBack,
  onAction,
}: {
  enabled: boolean
  onBack: () => void
  onAction: (action: MeetingHomeAction) => void
}) {
  const { colors } = useXGUITheme()
  const wide = useWindowDimensions().width >= 600
  return (
    <View style={{ flex: 1, backgroundColor: colors.background0 }}>
      <AppHeader title="会议" onBackPress={onBack} />
      <ScrollView
        contentContainerStyle={{
          padding: 20,
          paddingTop: 32,
          gap: 12,
          maxWidth: 840,
          width: "100%",
          alignSelf: "center",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16, marginBottom: 16 }}>
          <View
            style={{
              width: 56,
              height: 56,
              flexShrink: 0,
              borderRadius: 16,
              backgroundColor: colors.brand1,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <AppIcon icon={Video01Icon} size={28} color={colors.brand} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <Text
              style={{
                color: colors.textPrimary,
                fontSize: 16,
                lineHeight: 26,
                fontWeight: "600",
              }}
            >
              让每一次交流，更进一步
            </Text>
            <Text
              style={{
                color: colors.textSecondary,
                fontSize: 14,
                lineHeight: 23,
              }}
            >
              随时发起讨论，或为下一次相聚做好安排。
            </Text>
          </View>
        </View>
        {!enabled && (
          <Text
            accessibilityRole="alert"
            style={{ color: colors.textSecondary }}
          >
            会议服务暂不可用
          </Text>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {meetingHomeActions.map((action) => (
            <Pressable
              key={action.id}
              accessibilityRole="button"
              accessibilityLabel={action.title}
              disabled={!enabled}
              onPress={() => onAction(action.id)}
              style={({ pressed }) => ({
                width: wide ? "48%" : "100%",
                minHeight: 104,
                flexDirection: "row",
                gap: 14,
                alignItems: "flex-start",
                borderWidth: 1,
                borderColor: colors.separator,
                borderRadius: 16,
                padding: 18,
                backgroundColor: pressed
                  ? colors.background1
                  : colors.background2,
                opacity: enabled ? 1 : 0.5,
              })}
            >
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.brand1,
                }}
              >
                <AppIcon
                  icon={icons[action.icon]}
                  color={colors.brand}
                  size={24}
                />
              </View>
              <View style={{ flex: 1, gap: 8 }}>
                <Text
                  style={{
                    color: colors.textPrimary,
                    fontSize: 16,
                    lineHeight: 24,
                    fontWeight: "600",
                  }}
                >
                  {action.title}
                </Text>
                <Text
                  style={{
                    color: colors.textSecondary,
                    fontSize: 13,
                    lineHeight: 21,
                  }}
                >
                  {action.description}
                </Text>
              </View>
              <AppIcon
                icon={ArrowUpRight01Icon}
                color={colors.textSecondary}
                size={16}
              />
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </View>
  )
}
