import { AppIcon, type IconData } from "./app-icon"
import { iconSizes } from "./icon-metrics"

import { useXGUITheme } from "@/xgui"

export function ThemedIcon({
  color,
  icon,
  size = iconSizes.small,
}: {
  color?: string
  icon: IconData
  size?: number
}) {
  const { colors } = useXGUITheme()

  return <AppIcon icon={icon} color={color ?? colors.textPrimary} size={size} />
}
