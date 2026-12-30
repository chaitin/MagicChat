import NotificationOff01Icon from "@hugeicons/core-free-icons/dist/esm/NotificationOff01Icon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { View } from "react-native"

import type { ClientConversation } from "@/core/models"
import { useXGUITheme } from "@/xgui"

export function ConversationPreferenceIndicators({
  conversation,
}: {
  conversation: ClientConversation
}) {
  const { colors } = useXGUITheme()

  if (!conversation.notificationMuted) return null

  return (
    <View style={{ alignItems: "center", flexShrink: 0 }}>
      <AppIcon
        icon={NotificationOff01Icon}
        accessibilityLabel="消息免打扰"
        color={colors.textPlaceholder}
        size={iconSizes.small}
      />
    </View>
  )
}
