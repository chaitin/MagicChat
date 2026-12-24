// eslint-disable-next-line import/no-unresolved
import IconBriefcase from "@tabler/icons-react-native/IconBriefcase"
// eslint-disable-next-line import/no-unresolved
import IconRobotFace from "@tabler/icons-react-native/IconRobotFace"
// eslint-disable-next-line import/no-unresolved
import IconUser from "@tabler/icons-react-native/IconUser"
// eslint-disable-next-line import/no-unresolved
import IconUsers from "@tabler/icons-react-native/IconUsers"
import { useContext, useEffect, useMemo, useState, type ComponentType } from "react"
import { AvatarDetails, AvatarSource, ScopedAvatarImage } from "./avatar-source"
import { PixelRatio, View } from "react-native"
import { ProjectCover } from "./avatar-layers"
import {
  AVATAR_FALLBACK_ICON_STROKE_WIDTH,
  getAvatarFallbackColor,
  getAvatarFallbackIconSize,
  getGroupAvatarTileRects,
  selectGroupAvatarMembers,
  type AppAvatarType,
  type AvatarMember,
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
  members?: AvatarMember[]
  rounded?: boolean
  server: ServerTarget
  size?: number | keyof typeof AVATAR_TOKEN_SIZES
  square?: boolean
  type: AppAvatarType
}

export function AppAvatar({
  reuseInChat = false,
  entityId,
  accessibilityLabel,
  avatar,
  members = [],
  rounded = false,
  server,
  size = "$4",
  square = false,
  type,
}: AppAvatarProps) {
  const { colors } = useXGUITheme()
  const load = useContext(AvatarSource)
  const resolvedSize = typeof size === "number" ? size : AVATAR_TOKEN_SIZES[size]
  const radius = square
    ? 0
    : rounded
      ? resolvedSize / 2
      : Math.max(4, resolvedSize * 0.12)
  const entries = useMemo(
    () => type === "group" ? selectGroupAvatarMembers(members) : [],
    [members, type]
  )

  return (
    <View
      accessible={Boolean(accessibilityLabel)}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityLabel ? "image" : undefined}
      style={{
        alignItems: "center",
        backgroundColor: colors.background1,
        borderRadius: radius,
        height: resolvedSize,
        justifyContent: "center",
        overflow: "hidden",
        width: resolvedSize,
      }}
    >
      {entries.length && type === "group" && !avatar ? (
        <MemberGrid entries={entries} server={server} size={resolvedSize} />
      ) : (
        load && type === "group" && !avatar && entityId ? (
          <ScopedGroup key={entityId} id={entityId} size={resolvedSize} server={server} />
        ) : <Fallback size={resolvedSize} type={type} />
      )}
      {avatar && type === "project" && !entityId ? (
        <ProjectCover avatar={avatar} server={server} />
      ) : avatar && load && entityId ? (
        <ScopedAvatarImage
          key={JSON.stringify([server.id, server.url, type, entityId, avatar])}
          load={load} id={entityId} kind={type === "project" ? "user" : type} server={server}
          chatVersion={reuseInChat ? avatar : undefined}
        />
      ) : null}
    </View>
  )
}

function ScopedGroup({ id, size, server }: { id: string; size: number; server: ServerTarget }) {
  const source = useContext(AvatarDetails)
  const [tiles, setTiles] = useState<AvatarMember[]>([])
  // 只保留实际参与拼图的成员，不能让每个群头像常驻整份群成员表。
  useEffect(() => source?.watchMembers(id, (rows) => {
    setTiles(selectGroupAvatarMembers(rows))
  }), [source, id])
  if (!tiles.length) return <Fallback size={size} type="group" />
  return <MemberGrid entries={tiles} server={server} size={size} />
}

function Fallback({ size, type }: { size: number; type: AppAvatarType }) {
  const { colors } = useXGUITheme()
  const Icon = icons[type]
  const backgroundColor = colors[getAvatarFallbackColor(type)]

  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor,
        height: "100%",
        justifyContent: "center",
        width: "100%",
      }}
    >
      <Icon
        color={colors.textOnColor}
        size={getAvatarFallbackIconSize(size)}
        strokeWidth={AVATAR_FALLBACK_ICON_STROKE_WIDTH}
      />
    </View>
  )
}

function MemberGrid({
  entries,
  server,
  size,
}: {
  entries: AvatarMember[]
  server: ServerTarget
  size: number
}) {
  const tiles = getGroupAvatarTileRects(entries.length, size, PixelRatio.get())

  return (
    <View
      style={{
        height: size,
        left: 0,
        position: "absolute",
        top: 0,
        width: size,
        zIndex: 1,
      }}
    >
      {entries.map((member, index) => (
        <View key={`${member.name}-${index}`} style={{ ...tiles[index], overflow: "hidden", position: "absolute" }}>
          <AppAvatar avatar={member.avatar} entityId={member.id} server={server} size={tiles[index].width} square type={member.type ?? "user"} />
        </View>
      ))}
    </View>
  )
}
