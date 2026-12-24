import { useEffect, useState, type ReactNode } from "react"
import { Alert } from "react-native"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import { useLivePresence } from "@/features/contacts/live-presence"
import { GroupEditForm } from "@/features/conversation-details/group-edit-form"
import { EntityDetailAction } from "@/features/entity-details/entity-detail-action"
import { NamecardItem } from "@/features/entity-details/namecard-item"
import { SDKSendPicker, type PickerClient } from "@/features/send-to/sdk-send-picker"
import { useAvatarPreview } from "@/features/me/use-avatar-preview"
import { AvatarChooser } from "@/features/me/profile-view"
import { EntityProfileView, getPageTitle } from "@/features/entity-details/entity-profile-view"
import { XGUIButton, XGUIList, XGUIListItem } from "@/xgui"
import type { AccountScope, SDKClient, DirectoryGroup } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { manageableRole, type GroupSetting, type MemberChange } from "./directory-actions"
import { canEditGroup, updateGroup, watchProfile, type SDKProfile } from "./directory-model"
import { actionNames, type Page, type Confirmation } from "./group-confirmation"

export function Profile({
  inline,
  page,
  extra,
  session,
  server,
  onBack,
  onOpen,
  onSaved,
  onSaving,
  onChat,
  saving,
  group,
  onInvite,
  onChange,
  onAvatar,
}: {
  page: Page
  inline: boolean
  extra?: ReactNode
  session: AccountScope<
    PickerClient & {
      contacts: Pick<SDKClient["contacts"], "watchUser" | "watchApp" | "watchGroup" | "getUsers">
      groups: Pick<SDKClient["groups"], "rename" | "setAnnouncement">
    }
  >
  server: ReturnType<typeof sdkAvatarServer>
  onBack: () => void
  onOpen: (page: Page) => void
  onSaving: (saving: boolean) => void
  onSaved: () => void
  onChat?: (profile: SDKProfile) => void
  saving: boolean
  group?: DirectoryGroup
  onInvite: () => void
  onChange: (change: Confirmation) => void
  onAvatar: (change: Extract<GroupSetting, { type: "avatar" }>) => Promise<void>
}) {
  const [avatarOpen, setAvatarOpen] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [profile, setProfile] = useState<SDKProfile | null>()
  const preview = useAvatarPreview(server, profile)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const { id, type } = page
  const kind = type === "user" || type === "app" ? type : "group"
  const online = useLivePresence(kind, id)
  const book = session.client.contacts
  useEffect(
    () =>
      watchProfile(
        book,
        { id, type: kind },
        (value) => {
          setError(false)
          setProfile(value)
        },
        () => {
          setError(true)
          setProfile(null)
        },
      ),
    [book, kind, id, attempt],
  )

  if (profile?.type === "group" && (type === "name" || type === "announcement")) {
    return (
      <GroupEditForm
        editingAnnouncement={type === "announcement"}
        initialValue={type === "name" ? profile.displayName : (profile.announcement ?? "")}
        nameLimit={50}
        canManage={canEditGroup(profile)}
        onBack={onBack}
        onSave={async (value) => {
          onSaving(true)
          try {
            const pending = await updateGroup(session.client.groups, profile, type, value)
            onSaved()
            if (pending) Alert.alert("已保存", "本机资料稍后同步，无需重复提交。")
          } catch (reason) {
            const code = (reason as { code?: string })?.code
            throw Error(
              code === "offline"
                ? "当前离线，无法保存。"
                : code === "forbidden"
                  ? "当前账号没有修改权限。"
                  : "保存结果未确认，请先返回核对群资料。",
            )
          } finally {
            onSaving(false)
          }
        }}
      />
    )
  }
  return (
    <>
      <AppHeader title={getPageTitle(kind)} onBackPress={onBack} />
      {preview.gallery}
      {type === "group" ? (
        <AvatarChooser
          title="修改群头像"
          open={avatarOpen}
          onOpenChange={setAvatarOpen}
          savingAvatar={saving}
          onSaving={onSaving}
          onUpload={async (source) => {
            if (profile && canEditGroup(profile))
              await onAvatar({ type: "avatar", groupId: id, name: profile.displayName, source })
          }}
          onError={() =>
            Alert.alert("未能处理群头像", "请选择符合要求的 PNG、JPG 或 WebP 图片，原图不超过 5 MiB。")
          }
        />
      ) : null}
      {profile ? (
        <EntityProfileView
          onAvatarPress={preview.onPress}
          profile={profile.type === "app" ? { ...profile, online: online ?? null } : profile}
          server={server}
        >
          {profile.type === "user" ? (
            <XGUIList>
              <XGUIListItem
                title="在线状态"
                value={online === undefined ? "未知" : online ? "在线" : "离线"}
              />
            </XGUIList>
          ) : null}
          {profile.type === "group" ? (
            <XGUIList>
              <XGUIListItem
                title="可见范围"
                value={profile.visibility === "public" ? "公开群组" : "私有群组"}
                disabled={saving}
                onPress={
                  profile.joined && profile.myRole === "owner"
                    ? () =>
                        onChange({
                          type: "visibility",
                          groupId: id,
                          name: profile.displayName,
                          value: profile.visibility === "public" ? "private" : "public",
                        })
                    : undefined
                }
              />
              {canEditGroup(profile) ? (
                <XGUIListItem
                  separator
                  title="修改群头像"
                  disabled={saving}
                  onPress={() => setAvatarOpen(true)}
                />
              ) : null}
              {profile.joined ? (
                <XGUIListItem separator title="群成员" onPress={() => onOpen({ type: "members", id })} />
              ) : null}
              {profile.joined && profile.myRole ? (
                <XGUIListItem separator title="添加成员" disabled={saving} onPress={onInvite} />
              ) : null}
              {canEditGroup(profile) ? (
                <XGUIListItem
                  separator
                  title="群聊名称"
                  value={profile.displayName}
                  onPress={() => onOpen({ type: "name", id })}
                />
              ) : null}
              {profile.joined ? (
                <XGUIListItem
                  separator
                  title="群公告"
                  value={profile.announcement || "未设置"}
                  valuePlaceholder={!profile.announcement}
                  onPress={canEditGroup(profile) ? () => onOpen({ type: "announcement", id }) : undefined}
                />
              ) : null}
            </XGUIList>
          ) : null}
          {extra}
          <XGUIList>
            <NamecardItem disabled={saving} onPress={() => setSharing(true)} />
          </XGUIList>
          {sharing ? (
            <SDKSendPicker
              routed={inline}
              session={session}
              request={{ purpose: "namecard", entity: { type: profile.type, id: profile.id } }}
              onClose={() => setSharing(false)}
            />
          ) : null}
          {onChat && (profile.type !== "group" || profile.joined || profile.visibility === "public") ? (
            <EntityDetailAction
              currentUserId={session.account.userId}
              profile={profile}
              isPending={saving}
              onPress={() => {
                if (profile.type === "group" && !profile.joined)
                  onChange({ type: "join", groupId: id, name: profile.displayName })
                else onChat(profile)
              }}
            />
          ) : null}
          {group && profile.type !== "group" ? (
            <MemberActions
              group={group}
              self={session.account.userId}
              member={{ type: profile.type, id: profile.id }}
              name={profile.displayName}
              disabled={saving}
              onChange={onChange}
            />
          ) : null}
          {profile.type === "group" && profile.joined && profile.myRole ? (
            <XGUIList>
              <XGUIListItem
                centerContent
                destructive
                disabled={saving}
                title={profile.myRole === "owner" ? actionNames.dissolve : actionNames.leave}
                onPress={() => {
                  if (profile.myRole)
                    onChange({
                      type: profile.myRole === "owner" ? "dissolve" : "leave",
                      groupId: profile.id,
                      name: profile.displayName,
                      myRole: profile.myRole,
                    })
                }}
              />
            </XGUIList>
          ) : null}
        </EntityProfileView>
      ) : (
        <ContentState
          loading={profile === undefined}
          message={profile === undefined ? "正在加载资料" : error ? "资料加载失败" : "资料不存在或已不可访问"}
        >
          {error ? (
            <XGUIButton
              size="mini"
              onPress={() => {
                setError(false)
                setProfile(undefined)
                setAttempt((n) => n + 1)
              }}
            >
              重试
            </XGUIButton>
          ) : null}
        </ContentState>
      )}
    </>
  )
}

function MemberActions({
  group,
  self,
  member,
  name,
  disabled,
  onChange,
}: {
  group: DirectoryGroup
  self: string
  member: { type: "user" | "app"; id: string }
  name: string
  disabled: boolean
  onChange: (change: MemberChange) => void
}) {
  const role = manageableRole(group, self, member)
  if (!role) return null
  const action = role === "member" ? "promote" : "demote"
  const target = { groupId: group.id, member, role, name }
  return (
    <XGUIList>
      <XGUIListItem
        title={actionNames[action]}
        disabled={disabled}
        onPress={() => onChange({ ...target, type: action })}
      />
      <XGUIListItem
        title={actionNames.remove}
        separator
        destructive
        disabled={disabled}
        onPress={() => onChange({ ...target, type: "remove" })}
      />
    </XGUIList>
  )
}
