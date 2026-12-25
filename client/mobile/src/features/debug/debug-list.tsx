import ArrowRight01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowRight01Icon"
import { useRouter, type Href } from "expo-router"
import type { ReactNode } from "react"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { AppHeader } from "@/components/navigation/app-header"
import { XGUIList, XGUIListItem, useXGUITheme, type XGUIColors } from "@/xgui"

export function DebugList({ title, backTo, children }: {
  title: string
  backTo: string
  children: ReactNode
}) {
  const router = useRouter()
  return (
    <>
      <AppHeader title={title} onBackPress={() => router.canGoBack() ? router.back() : router.replace(backTo as Href)} />
      <KeyboardAwareScreen edges={["bottom"]} elastic>
        <XGUIList size="large">{children}</XGUIList>
      </KeyboardAwareScreen>
    </>
  )
}

export function DebugLink({ title, icon, color, href, separator }: {
  title: string
  icon: IconData
  color: keyof XGUIColors
  href: string
  separator?: boolean
}) {
  const router = useRouter()
  const { colors } = useXGUITheme()
  return (
    <XGUIListItem
      title={title}
      separator={separator}
      icon={({ size, strokeWidth }) => <AppIcon icon={icon} color={colors[color]} size={size} strokeWidth={strokeWidth} />}
      trailing={<AppIcon icon={ArrowRight01Icon} color={colors.textPlaceholder} size={iconSizes.chevron} />}
      onPress={() => router.push(href as Href)}
    />
  )
}
