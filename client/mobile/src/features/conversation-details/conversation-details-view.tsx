import Delete02Icon from "@hugeicons/core-free-icons/dist/esm/Delete02Icon"
import Logout01Icon from "@hugeicons/core-free-icons/dist/esm/Logout01Icon"
import MinusSignIcon from "@hugeicons/core-free-icons/dist/esm/MinusSignIcon"
import PlusSignIcon from "@hugeicons/core-free-icons/dist/esm/PlusSignIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { AppAvatar } from "@/components/avatar/app-avatar"
import type { ServerTarget } from "@/core/server-target"
import type { ClientConversation, ClientConversationMember } from "@/core/models"
import { XGUIActionSheet, XGUIList, XGUIListItem, XGUISwitch, useXGUITheme } from "@/xgui"

const MEMBER_AVATAR_SIZE = 40
const MEMBER_TILE_WIDTH = 56
const MEMBER_MIN_COLUMN_GAP = 12
const MEMBER_MAX_COLUMN_GAP = 24
const MEMBER_ROW_GAP = 12

export function GroupExitAction({ isGroupOwner, groupActionPending, runGroupAction }: {
  isGroupOwner: boolean
  groupActionPending: boolean
  runGroupAction: () => void
}) {
  const [groupActionSheetOpen, setGroupActionSheetOpen] = useState(false)
  return <>
      <View style={styles.section}>
        <XGUIList size="large">
          <XGUIListItem
            centerContent
            destructive
            disabled={groupActionPending}
            icon={({ color, size, strokeWidth }) => {
              const glyph = isGroupOwner ? Delete02Icon : Logout01Icon
              return (
                <AppIcon
                  icon={glyph}
                  color={color}
                  size={size}
                  strokeWidth={strokeWidth}
                />
              )
            }}
            onPress={
              groupActionPending
                ? undefined
                : () => setGroupActionSheetOpen(true)
            }
            title={
              groupActionPending
                ? isGroupOwner
                  ? "正在解散…"
                  : "正在退出…"
                : isGroupOwner
                  ? "解散群聊"
                  : "退出群聊"
            }
          />
        </XGUIList>
      </View>
    <XGUIActionSheet
      actions={[
        {
          destructive: true,
          disabled: groupActionPending,
          label: isGroupOwner ? "确认解散" : "确认退出",
          onPress: () => void runGroupAction(),
        },
      ]}
      description={
        isGroupOwner
          ? "解散后，所有成员将无法继续访问该群聊。"
          : "退出后，你将无法继续接收该群聊的消息。"
      }
      onOpenChange={setGroupActionSheetOpen}
      open={groupActionSheetOpen}
      title={isGroupOwner ? "确认解散群聊？" : "确认退出群聊？"}
    />
  </>
}

export function conversationDetailsTitle(conversation: ClientConversation) {
  if (conversation.type === "group") return "聊天信息 (" + conversation.memberCount + ")"
  return conversation.type === "topic" ? "话题详情" : "聊天详情"
}

export function ConversationDetailsFields({
  conversation, server, currentUserId, onAddPress, onRemovePress, onMemberPress, onGroupEdit,
  preferenceMutationPending, setMuted, setPinned,
}: {
  conversation: ClientConversation
  server: ServerTarget
  currentUserId: string
  onAddPress?: () => void
  onRemovePress?: () => void
  onMemberPress: (member: ClientConversationMember) => void
  onGroupEdit?: (field: "name" | "announcement") => void
  preferenceMutationPending: boolean
  setMuted: (value: boolean) => void
  setPinned?: (value: boolean) => void
}) {
  return (
    <>
      {conversation.type !== "topic" ? (
        <ContactArea conversation={conversation} server={server} currentUserId={currentUserId}
          onAddPress={onAddPress} onRemovePress={onRemovePress} onMemberPress={onMemberPress} />
      ) : null}
      {conversation.type === "group" ? (
        <View style={styles.section}>
          <XGUIList>
            <XGUIListItem title="群聊名称" value={conversation.name} onPress={onGroupEdit ? () => onGroupEdit("name") : undefined} />
            <XGUIListItem separator title="群公告" value={conversation.announcement?.trim() || "未设置"}
              valuePlaceholder={!conversation.announcement?.trim()} onPress={onGroupEdit ? () => onGroupEdit("announcement") : undefined} />
          </XGUIList>
        </View>
      ) : null}
      <View style={styles.section}>
        <XGUIList>
          <XGUIListItem title="消息免打扰" trailing={
            <XGUISwitch accessibilityLabel="消息免打扰" disabled={preferenceMutationPending}
              dimWhenDisabled={false} onValueChange={setMuted} value={conversation.notificationMuted} />
          } />
          <XGUIListItem separator title="置顶对话" trailing={
            <XGUISwitch accessibilityLabel="置顶对话" disabled={!setPinned || preferenceMutationPending}
              dimWhenDisabled={!setPinned} onValueChange={value => setPinned?.(value)} value={conversation.pinned} />
          } />
        </XGUIList>
      </View>
    </>
  )
}

function ContactArea({
  server,
  onRemovePress,
  conversation,
  currentUserId,
  onAddPress,
  onMemberPress,
}: {
  server: ServerTarget
  onRemovePress?: () => void
  conversation: ClientConversation
  currentUserId: string
  onAddPress?: () => void
  onMemberPress: (member: ClientConversationMember) => void
}) {
  const { colors } = useXGUITheme()
  const [contactAreaWidth, setContactAreaWidth] = useState(0)
  const members =
    conversation.type === "group"
      ? (conversation.members ?? [])
      : conversation.type === "direct"
        ? (conversation.members ?? []).filter(
            (member) =>
              member.type === "user" && !idsMatch(member.id, currentUserId)
          )
        : (conversation.members ?? []).filter((member) => member.type === "app")
  const canRemoveGroupMembers =
    conversation.type === "group" &&
    conversation.members?.some(
      (member) =>
        member.type === "user" &&
        idsMatch(member.id, currentUserId) &&
        (member.role === "owner" || member.role === "admin")
    )
  const tileCount = members.length + 1 + (canRemoveGroupMembers ? 1 : 0)
  const memberGridMetrics = getMemberGridMetrics(contactAreaWidth, tileCount)

  return (
    <View
      onLayout={(event) => {
        const nextWidth = Math.round(event.nativeEvent.layout.width)
        setContactAreaWidth((current) =>
          current === nextWidth ? current : nextWidth
        )
      }}
      style={[styles.contactArea, { backgroundColor: colors.background2 }]}
    >
      <View
        style={[
          styles.memberGrid,
          memberGridMetrics
            ? {
                columnGap: memberGridMetrics.columnGap,
                width: memberGridMetrics.width,
              }
            : null,
        ]}
      >
        {members.map((member) => (
          <MemberTile
            server={server}
            key={`${member.type}:${member.id}`}
            member={member}
            onPress={() => onMemberPress(member)}
          />
        ))}
        <PlaceholderMemberTile
          icon="plus"
          label="添加"
          onPress={onAddPress}
        />
        {canRemoveGroupMembers ? (
          <PlaceholderMemberTile icon="minus" label="移除" onPress={onRemovePress} />
        ) : null}
      </View>
    </View>
  )
}

function MemberTile({
  server,
  member,
  onPress,
}: {
  member: ClientConversationMember
  server: ServerTarget
  onPress: () => void
}) {
  const { colors } = useXGUITheme()
  const displayName = member.nickname.trim() || member.name.trim() || "未命名"

  return (
    <Pressable
      accessibilityLabel={`查看${displayName}的资料`}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.memberTile}
    >
      <AppAvatar
        accessibilityLabel={displayName}
        avatar={member.avatar}
        entityId={member.id}
        server={server}
        size={MEMBER_AVATAR_SIZE}
        type={member.type}
      />
      <Text
        numberOfLines={1}
        style={[styles.memberName, { color: colors.textSecondary }]}
      >
        {displayName}
      </Text>
    </Pressable>
  )
}

function PlaceholderMemberTile({
  icon,
  label,
  onPress,
}: {
  icon: "minus" | "plus"
  label: string
  onPress?: () => void
}) {
  const { colors } = useXGUITheme()
  const glyph = icon === "plus" ? PlusSignIcon : MinusSignIcon

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.memberTile}
    >
      <View
        style={[
          styles.placeholderAvatar,
          {
            borderColor: colors.foreground4,
          },
        ]}
      >
        <AppIcon icon={glyph} color={colors.textPlaceholder} size={30} strokeWidth={1.5} />
      </View>
      <Text style={[styles.memberName, { color: colors.textSecondary }]}>
        {label}
      </Text>
    </Pressable>
  )
}

function getMemberGridMetrics(containerWidth: number, tileCount: number) {
  const availableWidth = containerWidth - 32
  if (availableWidth <= 0 || tileCount <= 0) return null

  const fittingColumns = Math.max(
    1,
    Math.floor(
      (availableWidth + MEMBER_MIN_COLUMN_GAP) /
        (MEMBER_TILE_WIDTH + MEMBER_MIN_COLUMN_GAP)
    )
  )
  const columns = Math.min(fittingColumns, tileCount)
  if (columns === 1) {
    return { columnGap: 0, width: MEMBER_TILE_WIDTH }
  }

  const flexibleGap =
    (availableWidth - columns * MEMBER_TILE_WIDTH) / (columns - 1)
  const columnGap = Math.min(
    MEMBER_MAX_COLUMN_GAP,
    Math.max(MEMBER_MIN_COLUMN_GAP, flexibleGap)
  )

  return {
    columnGap,
    width: columns * MEMBER_TILE_WIDTH + (columns - 1) * columnGap,
  }
}

export function idsMatch(left: string, right: string) {
  return left.toLocaleLowerCase() === right.toLocaleLowerCase()
}

export const styles = StyleSheet.create({
  actionSection: {
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  centeredState: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  contactArea: {
    paddingHorizontal: 16,
    paddingVertical: 20,
  },
  memberGrid: {
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: MEMBER_ROW_GAP,
  },
  memberName: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 6,
    textAlign: "center",
    width: MEMBER_TILE_WIDTH,
  },
  memberTile: {
    alignItems: "center",
    width: MEMBER_TILE_WIDTH,
  },
  placeholderAvatar: {
    alignItems: "center",
    borderRadius: 7,
    borderStyle: "dashed",
    borderWidth: 1,
    height: MEMBER_AVATAR_SIZE,
    justifyContent: "center",
    width: MEMBER_AVATAR_SIZE,
  },
  screen: {
    flex: 1,
  },
  section: {},
  stateText: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
  },
})
