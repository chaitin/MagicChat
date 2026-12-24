// eslint-disable-next-line import/no-unresolved
import IconBriefcase from "@tabler/icons-react-native/IconBriefcase"
// eslint-disable-next-line import/no-unresolved
import IconRobotFace from "@tabler/icons-react-native/IconRobotFace"
// eslint-disable-next-line import/no-unresolved
import IconUser from "@tabler/icons-react-native/IconUser"
// eslint-disable-next-line import/no-unresolved
import IconUsers from "@tabler/icons-react-native/IconUsers"
import { useContext, type ComponentType, type ReactElement } from "react"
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

type AvatarIcon = ComponentType<{
  color?: string
  size?: number
  strokeWidth?: number
}>

const AVATAR_TOKEN_SIZES = { "$3": 36, "$4": 44, "$7": 74 } as const

const icons: Record<AppAvatarType, AvatarIcon> = {
  app: IconRobotFace,
  group: IconUsers,
  project: IconBriefcase,
  user: IconUser,
}

export type AppAvatarProps = {
  reuseInChat?: boolean
  entityId?: string
  accessibilityLabel?: string
  avatar?: string | null
  rounded?: boolean
  server: ServerTarget
  size?: number | keyof typeof AVATAR_TOKEN_SIZES
  type: AppAvatarType
}

export function AppAvatar({
  reuseInChat = false,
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
  const resolvedSize = typeof size === "number" ? size : AVATAR_TOKEN_SIZES[size]
  const radius = rounded ? resolvedSize / 2 : Math.max(4, resolvedSize * 0.12)
  const Icon = icons[type]

  function render(image?: ReactElement) {
    return (
      <View
        accessible={Boolean(accessibilityLabel)}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole={accessibilityLabel ? "image" : undefined}
        style={{
          alignItems: "center",
          backgroundColor: image ? AVATAR_IMAGE_BACKGROUND : colors[getAvatarFallbackColor(type)],
          borderRadius: radius,
          height: resolvedSize,
          justifyContent: "center",
          overflow: "hidden",
          width: resolvedSize,
        }}
      >
        {image ?? (
          <Icon
            color={colors.textOnColor}
            size={getAvatarFallbackIconSize(resolvedSize)}
            strokeWidth={AVATAR_FALLBACK_ICON_STROKE_WIDTH}
          />
        )}
      </View>
    )
  }

  if (!avatar?.trim()) return render()
  const key = JSON.stringify([server.id, server.url, type, entityId, avatar])
  if (type === "project" && !entityId) {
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
      chatVersion={reuseInChat ? avatar : undefined}
      render={render}
    />
  )
}
