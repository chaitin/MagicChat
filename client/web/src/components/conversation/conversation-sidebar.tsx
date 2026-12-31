import { RTCActiveMeetingBanner } from "@/features/rtc/rtc-provider"
import * as React from "react"
import { Plus } from "@/components/icons"
import { toast } from "sonner"
import { GlobalSearchCommand } from "@/components/global-search-command"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type {
  ClientConversation,
  ClientMessage,
  ClientMessageSearchResult,
  ClientUser,
  ContactApp,
  ContactGroup,
  ContactUser,
} from "@/lib/client-data-api"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
import { createConversationMentionLabelResolver } from "@/lib/conversation-mention-labels"
import type { ConversationDrafts } from "@/lib/conversation-drafts"
import type { DirectorySearchItem } from "@/lib/local-search"
import { getConversationListPreview } from "@/features/chat/sidebar/conversation-preview"
import { draftPreview } from "../../../../shared/conversation-preview"
import { ConversationSidebarRow } from "@/features/chat/sidebar/conversation-sidebar-row"
import {
  type ConversationFilter,
  conversationFilterOptions,
  getConversationListRows,
  getEmptyConversationFilterMessage,
} from "@/features/chat/sidebar/conversation-rows"

export function ConversationSidebar({
  activeConversationId,
  appsById,
  contactApps = [],
  contactGroups = [],
  contacts = [],
  contactsById,
  conversations,
  currentUser,
  drafts,
  getLatestCachedMessage = () => undefined,
  onCreateGroup,
  onDismissConversation,
  onOpenGlobalSearch,
  onSelectDirectoryItem = noopSelectDirectoryItem,
  onSelectConversation,
  onSelectMessageResult,
  onSetConversationMuted,
  onSetConversationPinned,
  onRowRender,
}: {
  activeConversationId: string
  appsById: ReadonlyMap<string, ContactApp>
  contactApps?: ContactApp[]
  contactGroups?: ContactGroup[]
  contacts?: ContactUser[]
  contactsById: ReadonlyMap<string, ContactUser>
  conversations: ClientConversation[]
  currentUser: ClientUser
  drafts: ConversationDrafts
  getLatestCachedMessage?: (conversationId: string) => ClientMessage | undefined
  onCreateGroup: () => void
  onDismissConversation?: (conversationId: string) => Promise<void>
  onOpenGlobalSearch?: () => void
  onSelectDirectoryItem?: (item: DirectorySearchItem) => void
  onSelectConversation: (conversationId: string) => void
  onSelectMessageResult?: (result: ClientMessageSearchResult) => void
  onSetConversationMuted?: (
    conversationId: string,
    muted: boolean
  ) => Promise<void>
  onSetConversationPinned: (
    conversationId: string,
    pinned: boolean
  ) => Promise<void>
  onRowRender?: (conversationId: string) => void
}) {
  const [conversationFilter, setConversationFilter] =
    React.useState<ConversationFilter>("all")
  const [pinningConversationId, setPinningConversationId] = React.useState("")
  const [mutingConversationId, setMutingConversationId] = React.useState("")
  const [dismissingConversationId, setDismissingConversationId] =
    React.useState("")
  const [dismissCandidate, setDismissCandidate] =
    React.useState<ClientConversation | null>(null)
  const [listNow, setListNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const interval = window.setInterval(() => setListNow(Date.now()), 60_000)
    return () => window.clearInterval(interval)
  }, [])
  const visibleRows = React.useMemo(
    () =>
      getConversationListRows({
        activeConversationId,
        conversations,
        filter: conversationFilter,
        now: listNow,
      }),
    [activeConversationId, conversationFilter, conversations, listNow]
  )

  const handlePinnedChange = React.useCallback(
    async (conversation: ClientConversation, pinned: boolean) => {
      if (pinningConversationId) {
        return
      }
      setPinningConversationId(conversation.id)
      try {
        await onSetConversationPinned(conversation.id, pinned)
        toast.success(pinned ? "会话已置顶" : "已取消置顶")
      } catch (error) {
        toast.error(
          getClientDataErrorMessage(
            error,
            pinned ? "置顶会话失败" : "取消置顶失败"
          )
        )
      } finally {
        setPinningConversationId("")
      }
    },
    [onSetConversationPinned, pinningConversationId]
  )

  const handleMutedChange = React.useCallback(
    async (conversation: ClientConversation, muted: boolean) => {
      if (mutingConversationId || !onSetConversationMuted) {
        return
      }
      setMutingConversationId(conversation.id)
      try {
        await onSetConversationMuted(conversation.id, muted)
        toast.success(muted ? "已开启消息免打扰" : "已取消消息免打扰")
      } catch (error) {
        toast.error(
          getClientDataErrorMessage(
            error,
            muted ? "开启消息免打扰失败" : "取消消息免打扰失败"
          )
        )
      } finally {
        setMutingConversationId("")
      }
    },
    [mutingConversationId, onSetConversationMuted]
  )

  async function handleDismissConversation() {
    if (
      !dismissCandidate ||
      dismissingConversationId ||
      !onDismissConversation
    ) {
      return
    }
    const conversation = dismissCandidate
    setDismissingConversationId(conversation.id)
    try {
      await onDismissConversation(conversation.id)
      setDismissCandidate(null)
      toast.success("对话已删除")
    } catch (error) {
      toast.error(getClientDataErrorMessage(error, "删除对话失败"))
    } finally {
      setDismissingConversationId("")
    }
  }

  function handleConversationListContextMenu(
    event: React.MouseEvent<HTMLDivElement>
  ) {
    const target = event.target

    if (
      target instanceof Element &&
      target.closest("[data-conversation-list-item-trigger]")
    ) {
      return
    }

    event.preventDefault()
  }

  function getSearchConversationDescription(conversation: ClientConversation) {
    return getConversationListPreview(
      conversation,
      getLatestCachedMessage(conversation.id),
      createConversationMentionLabelResolver({
        appsById,
        contactsById,
        conversation,
        currentUser,
      }),
      currentUser,
      contactsById,
      appsById,
      { selected: true }
    ).description
  }

  const rowActionsRef = React.useRef({
    dismiss: setDismissCandidate,
    mute: handleMutedChange,
    pin: handlePinnedChange,
    select: onSelectConversation,
  })
  React.useEffect(() => {
    rowActionsRef.current = {
      dismiss: setDismissCandidate,
      mute: handleMutedChange,
      pin: handlePinnedChange,
      select: onSelectConversation,
    }
  }, [handleMutedChange, handlePinnedChange, onSelectConversation])
  const dismissRow = React.useCallback(
    (conversation: ClientConversation) =>
      rowActionsRef.current.dismiss(conversation),
    []
  )
  const muteRow = React.useCallback(
    (conversation: ClientConversation, muted: boolean) =>
      void rowActionsRef.current.mute(conversation, muted),
    []
  )
  const pinRow = React.useCallback(
    (conversation: ClientConversation, pinned: boolean) =>
      void rowActionsRef.current.pin(conversation, pinned),
    []
  )
  const selectRow = React.useCallback(
    (conversationId: string) => rowActionsRef.current.select(conversationId),
    []
  )

  return (
    <Sidebar className="border-r bg-background" collapsible="none">
      <SidebarHeader className="gap-0 p-0">
        <div className="flex h-14 items-center justify-between px-4">
          <h1 className="text-base font-medium">消息</h1>
          <div className="flex items-center gap-1">
            <GlobalSearchCommand
              contactApps={contactApps}
              contactGroups={contactGroups}
              contacts={contacts}
              conversations={conversations}
              currentUserId={currentUser.id}
              getConversationDescription={getSearchConversationDescription}
              onOpen={onOpenGlobalSearch}
              onSelectDirectoryItem={onSelectDirectoryItem}
              onSelectConversation={onSelectConversation}
              onSelectMessageResult={onSelectMessageResult}
            />
            <Button
              aria-label="发起群聊"
              size="icon-sm"
              onClick={onCreateGroup}
              title="发起群聊"
              type="button"
              variant="ghost"
            >
              <Plus className="size-4" />
            </Button>
          </div>
        </div>
        <div className="px-4 pb-3">
          <Tabs
            className="gap-0"
            onValueChange={(value) =>
              setConversationFilter(value as ConversationFilter)
            }
            value={conversationFilter}
          >
            <TabsList aria-label="会话类型" className="grid w-full grid-cols-4">
              {conversationFilterOptions.map((option) => (
                <TabsTrigger key={option.value} value={option.value}>
                  {option.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <RTCActiveMeetingBanner />
      </SidebarHeader>
      <SidebarContent onContextMenu={handleConversationListContextMenu}>
        <SidebarMenu className="px-2 pb-3">
          {visibleRows.length === 0 && (
            <SidebarMenuItem>
              <div className="px-3 py-8 text-center text-sm text-muted-foreground">
                {getEmptyConversationFilterMessage(conversationFilter)}
              </div>
            </SidebarMenuItem>
          )}
          {visibleRows.map(({ conversation, nested }) => (
            <ConversationSidebarRow
              appsById={appsById}
              contactsById={contactsById}
              conversation={conversation}
              currentUser={currentUser}
              dismissing={dismissingConversationId === conversation.id}
              draftText={
                conversation.topic?.archived
                  ? undefined
                  : draftPreview(drafts[conversation.id])
              }
              key={conversation.id}
              lastCachedMessage={getLatestCachedMessage(conversation.id)}
              muting={mutingConversationId === conversation.id}
              nested={nested}
              onDismiss={dismissRow}
              onMutedChange={muteRow}
              onPinnedChange={pinRow}
              onRender={onRowRender}
              onSelect={selectRow}
              pinning={pinningConversationId === conversation.id}
              selected={conversation.id === activeConversationId}
            />
          ))}
        </SidebarMenu>
      </SidebarContent>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !dismissingConversationId) {
            setDismissCandidate(null)
          }
        }}
        open={Boolean(dismissCandidate)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除对话？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后，该对话将暂时从列表中移除。收到新消息后会重新显示，聊天记录不会删除，也不会退出群聊。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(dismissingConversationId)}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(dismissingConversationId)}
              onClick={(event) => {
                event.preventDefault()
                void handleDismissConversation()
              }}
              variant="destructive"
            >
              {dismissingConversationId ? "删除中..." : "删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sidebar>
  )
}

function noopSelectDirectoryItem() {}
