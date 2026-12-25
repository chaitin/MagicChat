import StudentCardIcon from "@hugeicons/core-free-icons/dist/esm/StudentCardIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { XGUIListItem, useXGUITheme } from "@/xgui"

export function NamecardItem({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  const { colors } = useXGUITheme()
  return (
    <XGUIListItem
      accessibilityLabel="分享名片"
      centerContent
      leading={<AppIcon icon={StudentCardIcon} color={colors.link} size={iconSizes.list} />}
      link
      minHeight={60}
      disabled={disabled}
      onPress={onPress}
      title="分享名片"
      titleFontSize={16}
    />
  )
}
