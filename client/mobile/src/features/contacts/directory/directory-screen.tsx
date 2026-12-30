import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { BackHandler, Modal, View } from "react-native"
import { useIsFocused, useRouter } from "expo-router"
import { buildAddGroupMembersHref, buildGroupConversationEditHref } from "@/navigation/conversations"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import type { ClientConversation } from "@/core/models"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { PresenceWatch } from "@/features/contacts/live-presence"
import type { DirectoryCategory, DirectoryItem } from "@/features/contacts/contact-directory-model"
import { ContactMultiSelectView } from "@/features/conversation-details/contact-multi-select-view"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import { XGUIDialog, useXGUITheme } from "@/xgui"
import type { AccountScope, SDKClient } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { DirectoryBrowser, DirectorySearch, useDirectory } from "./directory-browser"
import { canInvite, groupUsers } from "./directory-actions"
import { actionNames, confirmText, type Page } from "./group-confirmation"
import {
  useDirectoryCommands,
  useGroupRoster,
  type DirectoryDestination,
  type DirectoryCommands,
} from "./use-directory-commands"
import type { PickerClient } from "@/features/send-to/sdk-send-picker"
import { Profile } from "./directory-profile"

function reference(item: DirectoryItem): EntityReference {
  return { type: item.type, id: item.value.id }
}

type DirectoryClient = PickerClient &
  DirectoryCommands & {
    contacts: Pick<
      SDKClient["contacts"],
      "watch" | "getUsers" | "refresh" | "watchGroup" | "watchUser" | "watchApp"
    >
    groups: Pick<SDKClient["groups"], "rename" | "setAnnouncement">
    presence: Pick<SDKClient["presence"], "watch">
  }

export function SDKDirectory({
  inline = false,
  session,
  creating = false,
  initialSelectedUserIds,
  startAt,
  groupId,
  entity,
  children,
  onClose,
  onConversation,
}: {
  session: AccountScope<DirectoryClient>
  inline?: boolean
  creating?: boolean
  initialSelectedUserIds?: string[]
  startAt?: "invite" | "members" | "name" | "announcement" | "group"
  groupId?: string
  entity?: EntityReference
  children?: ReactNode
  onClose: () => void
  onConversation: (conversation: ClientConversation) => void
}) {
  const { colors } = useXGUITheme()
  const focused = useIsFocused()
  const router = useRouter()
  const [server] = useState(() => sdkAvatarServer(session.account))
  const [category, setCategory] = useState<DirectoryCategory | "search" | null>(null)
  const directEntry = !!groupId || !!entity
  const [pages, setPages] = useState<Page[]>(() => {
    if (entity) return [entity]
    if (!groupId) return []
    const root: Page = { type: "group", id: groupId }
    return startAt && startAt !== "group" && startAt !== "invite"
      ? [root, { type: startAt, id: groupId }]
      : [root]
  })
  const [picker, setPicker] = useState<"create" | "invite" | null>(
    creating ? "create" : startAt === "invite" ? "invite" : null,
  )
  const directory = useDirectory(session.client.contacts, !directEntry || picker === "invite")
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  const activeGroup = pages.find((p) => p.type === "group")?.id
  const rosterId = picker === "invite" || pages.at(-2)?.type === "members" ? activeGroup : undefined
  const { roster, group } = useGroupRoster(session.client.contacts, rosterId)
  const navigate = useCallback(
    (destination: DirectoryDestination) => {
      if (destination === "member") {
        if (pages.length === 2 && (startAt === "name" || startAt === "announcement" || startAt === "members"))
          onClose()
        else setPages((previous) => previous.slice(0, -1))
        return
      }
      setPicker(null)
      if (
        (destination === "created" && creating) ||
        (destination === "invited" && startAt === "invite") ||
        (destination === "exit" && directEntry)
      )
        onClose()
      else if (destination === "exit" || destination === "reset") setPages([])
    },
    [pages.length, creating, startAt, directEntry, onClose],
  )
  const { saving, setSaving, busy, confirm, setConfirm, openChat, applyGroupAction } = useDirectoryCommands(
    session.client,
    session.account.userId,
    activeGroup,
    navigate,
    (conversation) => {
      if (!inline && !creating) onClose()
      onConversation(conversation)
    },
  )
  const page = pages.at(-1)
  const push = (next: Page) => {
    if (busy.current || saving) return
    if (inline && (next.type === "name" || next.type === "announcement")) {
      router.push(buildGroupConversationEditHref(next.id, next.type))
    } else setPages((previous) => [...previous, next])
  }
  const pop = () => navigate("member")
  function back() {
    if (saving || busy.current) return
    if (creating || (picker === "invite" && startAt === "invite")) return onClose()
    if (picker) {
      setPicker(null)
      return
    }
    if (pages.length > (directEntry ? 1 : 0)) pop()
    else if (category) setCategory(null)
    else onClose()
  }
  useEffect(() => {
    if (!inline || !focused) return
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!overlay.current?.requestClose()) back()
      return true
    })
    return () => listener.remove()
  })

  const view = (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background0 }}>
      <PresenceWatch.Provider value={session.client.presence.watch}>
        <XGUIOverlayHost ref={overlay}>
          {!directEntry && !creating ? (
            <View style={{ flex: 1, display: page || picker ? "none" : "flex" }}>
              <DirectoryBrowser
                directory={directory}
                onCreate={() => setPicker("create")}
                session={session}
                server={server}
                category={category}
                onCategory={setCategory}
                onItemPress={(item) => push(reference(item))}
                onBack={back}
              />
            </View>
          ) : null}
          {picker ? (
            <KeyboardAwareScreen edges={[]} scrollable={false}>
              {!directory.contacts ||
              (picker === "invite" && (!group || !canInvite(group, session.account.userId))) ? (
                <>
                  <AppHeader title={actionNames[picker]} onBackPress={back} />
                  <ContentState
                    message={
                      directory.errorMessage ||
                      (roster === undefined ? "正在加载联系人…" : "暂时无法邀请，请重新核对群资料。")
                    }
                  />
                </>
              ) : (
                <ContactMultiSelectView
                  initialSelectedUserIds={picker === "create" ? initialSelectedUserIds : undefined}
                  title={actionNames[picker]}
                  contacts={directory.contacts}
                  currentUserId={session.account.userId}
                  excludedUserIds={group ? groupUsers(group) : []}
                  server={server}
                  showPresence={false}
                  isReady
                  contactsError={!!directory.errorMessage}
                  onCancel={back}
                  onComplete={(userIds) => {
                    if (picker === "create") setConfirm({ type: "create", userIds })
                    else if (group) setConfirm({ type: "invite", groupId: group.id, userIds })
                  }}
                  submitting={saving}
                />
              )}
            </KeyboardAwareScreen>
          ) : page ? (
            page.type === "members" ? (
              <DirectorySearch
                session={session}
                server={server}
                groupId={page.id}
                onBack={back}
                onItemPress={(item) => push(reference(item))}
              />
            ) : (
              <Profile
                inline={inline}
                key={page.type + ":" + page.id}
                page={page}
                session={session}
                server={server}
                onBack={back}
                onOpen={push}
                onSaving={setSaving}
                onSaved={pop}
                saving={saving}
                group={group}
                onInvite={() => {
                  if (busy.current || saving) return
                  if (inline) router.push(buildAddGroupMembersHref(page.id))
                  else setPicker("invite")
                }}
                onChange={setConfirm}
                onAvatar={applyGroupAction}
                onChat={pages.length === 1 && (children || groupId) ? undefined : openChat}
                extra={pages.length === 1 ? children : null}
              />
            )
          ) : null}
          {confirm ? (
            <XGUIDialog
              open
              dismissible
              title={actionNames[confirm.type]}
              description={confirmText(confirm)}
              onOpenChange={(open) => {
                if (!open) setConfirm(null)
              }}
              actions={[
                { label: "取消", onPress: () => setConfirm(null) },
                {
                  label:
                    confirm.type === "dissolve" ? "确认解散" : confirm.type === "leave" ? "确认退出" : "确认",
                  variant:
                    "myRole" in confirm || confirm.type === "remove" || confirm.type === "demote"
                      ? "destructive"
                      : "primary",
                  onPress: () =>
                    void (confirm.type === "create" ? openChat(confirm) : applyGroupAction(confirm)),
                },
              ]}
            />
          ) : null}
        </XGUIOverlayHost>
      </PresenceWatch.Provider>
    </GestureHandlerRootView>
  )
  return inline ? (
    view
  ) : (
    <Modal
      visible
      onRequestClose={() => {
        if (!overlay.current?.requestClose()) back()
      }}
    >
      {view}
    </Modal>
  )
}
