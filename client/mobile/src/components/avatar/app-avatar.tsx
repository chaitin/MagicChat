import Briefcase01Icon from "@hugeicons/core-free-icons/dist/esm/Briefcase01Icon"
import Robot01Icon from "@hugeicons/core-free-icons/dist/esm/Robot01Icon"
import UserIcon from "@hugeicons/core-free-icons/dist/esm/UserIcon"
import UserMultipleIcon from "@hugeicons/core-free-icons/dist/esm/UserMultipleIcon"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import { useContext, type ReactElement } from "react"
import { AvatarSource, ScopedAvatarImage } from "./avatar-source"
import { View } from "react-native"
import { ProjectCover } from "./avatar-layers"
import {
  AVATAR_FALLBACK_ICON_STROKE_WIDTH,
  AVATAR_IMAGE_BACKGROUND,
  getAvatarFallbackColor,
  getAvatarFallbackIconSize,
  type AppAvatarType,
} from "@/components/avatar/avatar-strategy"
import type { ServerTarget } from "@/core/server-target"
import { useXGUITheme } from "@/xgui"

const AVATAR_TOKEN_SIZES = { "$3": 36, "$4": 44, "$7": 74 } as const

const icons: Record<AppAvatarType, IconData> = {
  app: Robot01Icon,
  group: UserMultipleIcon,
  project: Briefcase01Icon,
  user: UserIcon,
}

export type AppAvatarProps = {
  chatMessageId?: string
  entityId?: string
  accessibilityLabel?: string
  avatar?: string | null
  rounded?: boolean
  server: ServerTarget
  size?: number | keyof typeof AVATAR_TOKEN_SIZES
  type: AppAvatarType
}

export function AppAvatar({
  chatMessageId,
  entityId,
  accessibilityLabel,
  avatar,
  rounded = false,
  server,
  size = "$4",
  type,
}: AppAvatarProps) {
  const { colors } = useXGUITheme()
  const load = useContext(AvatarSource)
  const chat = chatMessageId !== undefined
  const resolvedSize = typeof size === "number" ? size : AVATAR_TOKEN_SIZES[size]
  const radius = rounded ? resolvedSize / 2 : Math.max(4, resolvedSize * 0.12)
  const glyph = icons[type]

  function render(image?: ReactElement) {
    return (
      <View
        accessible={Boolean(accessibilityLabel)}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole={accessibilityLabel ? "image" : undefined}
        style={{
          alignItems: "center",
          backgroundColor: chat ? colors.background0 : image ? AVATAR_IMAGE_BACKGROUND : colors[getAvatarFallbackColor(type)],
          borderRadius: radius,
          height: resolvedSize,
          justifyContent: "center",
          overflow: "hidden",
          width: resolvedSize,
        }}
      >
        {image ?? (!chat && (
          <AppIcon
            icon={glyph}
            color={colors.textOnColor}
            size={getAvatarFallbackIconSize(resolvedSize)}
            strokeWidth={AVATAR_FALLBACK_ICON_STROKE_WIDTH}
          />
        ))}
      </View>
    )
  }

  if (!chat && !avatar?.trim()) return render()
  const key = JSON.stringify([server.id, server.url, type, entityId, avatar, chatMessageId])
  if (type === "project" && !entityId && avatar) {
    return <ProjectCover key={key} avatar={avatar} server={server} render={render} />
  }
  if (!load || !entityId) return render()
  return (
    <ScopedAvatarImage
      key={key}
      load={load}
      id={entityId}
      kind={type === "project" ? "user" : type}
      server={server}
      chatMessageId={chatMessageId}
      chatVersion={chat ? avatar?.trim() ?? "" : undefined}
      render={render}
    />
  )
}
