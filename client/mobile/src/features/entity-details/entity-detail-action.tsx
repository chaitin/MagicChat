import BubbleChatIcon from "@hugeicons/core-free-icons/dist/esm/BubbleChatIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import type { EntityProfile } from "@/domain/entities/entity-profile"
import { XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"

export function EntityDetailAction({
  currentUserId,
  isPending,
  onPress,
  profile,
}: {
  currentUserId: string | null
  isPending: boolean
  onPress: () => void
  profile: EntityProfile
}) {
  const { colors } = useXGUITheme()

  if (profile.type === "user" && profile.id === currentUserId) return null

  const joiningGroup = profile.type === "group" && !profile.joined
  const title = joiningGroup ? "加入群聊" : "发消息"

  return (
    <XGUIList>
      <XGUIListItem
        accessibilityLabel={title}
        centerContent
        disabled={isPending}
        leading={joiningGroup ? undefined : <AppIcon icon={BubbleChatIcon} color={colors.link} size={iconSizes.list} />}
        link
        minHeight={60}
        onPress={onPress}
        title={title}
        titleFontSize={16}
      />
    </XGUIList>
  )
}
