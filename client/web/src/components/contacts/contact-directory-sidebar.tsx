import { useDirectoryFeedback } from "@/components/contacts/directory-feedback"
import { useState } from "react"
import { Blocks, RefreshCw, Search } from "lucide-react"
import type {
  DirectorySelection,
  DirectoryTab,
} from "@/components/contacts/contact-directory"
import {
  directoryItemKey,
  isDirectorySelection,
} from "@/components/contacts/contact-directory"
import { AppCredentialsDialog } from "@/components/contacts/app-credentials-dialog"
import { CreateAppDialog } from "@/components/contacts/create-app-dialog"
import { Button } from "@/components/ui/button"
import { Sidebar, SidebarHeader, SidebarInput } from "@/components/ui/sidebar"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type {
  ContactApp,
  ContactGroup,
  ContactUser,
} from "@/lib/client-data-api"
import type { ClientAppCredentials } from "@/lib/client-api/apps"
import { cn } from "@/lib/utils"
import { ContactListItem } from "@/features/contacts/directory-items"
import {
  DirectoryList,
  DirectorySectionCollapsible,
  GroupDirectoryList,
  AppDirectoryList,
  DirectoryEmptyState,
} from "@/features/contacts/directory-sections"

export function ContactDirectorySidebar({
  activeKeyword,
  activeSelection,
  activeTab,
  appGrantUsers,
  apps,
  contacts,
  currentUserId,
  groups,
  organizationName,
  refreshing,
  onActiveTabChange,
  onKeywordChange,
  onRefresh,
  onSelect,
  onStartAppConversation,
  onStartContactConversation,
  onStartGroupConversation,
  openingDirectoryItemKey,
}: {
  activeKeyword: string
  activeSelection: DirectorySelection | null
  activeTab: DirectoryTab
  appGrantUsers: ContactUser[]
  apps: ContactApp[]
  contacts: ContactUser[]
  currentUserId: string
  groups: ContactGroup[]
  organizationName: string
  refreshing?: boolean
  onActiveTabChange: (tab: DirectoryTab) => void
  onKeywordChange: (keyword: string) => void
  onRefresh: () => void
  onSelect: (selection: DirectorySelection) => void
  onStartAppConversation: (app: ContactApp) => void
  onStartContactConversation: (contact: ContactUser) => void
  onStartGroupConversation: (group: ContactGroup) => void
  openingDirectoryItemKey: string
}) {
  const [createAppDialogOpen, setCreateAppDialogOpen] = useState(false)
  const directoryFeedback = useDirectoryFeedback()
  const [createdAppCredentials, setCreatedAppCredentials] =
    useState<ClientAppCredentials | null>(null)
  const activeTabLabel = getDirectoryTabLabel(activeTab)
  const normalizedCurrentUserId = currentUserId.toLowerCase()
  const builtInApps = apps.filter((app) => app.creatorUserId === null)
  const ownedApps = apps.filter(
    (app) => app.creatorUserId?.toLowerCase() === normalizedCurrentUserId
  )
  const otherApps = apps.filter(
    (app) =>
      app.creatorUserId !== null &&
      app.creatorUserId.toLowerCase() !== normalizedCurrentUserId
  )
  const joinedGroups = groups.filter((group) => group.joined)
  const publicGroups = groups.filter((group) => group.visibility === "public")

  return (
    <Sidebar className="border-r bg-background" collapsible="none">
      <SidebarHeader className="gap-0 p-0">
        <div className="flex h-14 items-center justify-between px-4">
          <h1 className="text-base font-medium">通讯录</h1>
          <Button
            aria-label="刷新通讯录"
            title="刷新通讯录"
            variant="ghost"
            size="icon-sm"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
          </Button>
        </div>
      </SidebarHeader>
      <Tabs
        className="min-h-0 flex-1 gap-0"
        onValueChange={(value) => onActiveTabChange(value as DirectoryTab)}
        value={activeTab}
      >
        <div className="px-4 pb-3">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="user">联系人</TabsTrigger>
            <TabsTrigger value="app">应用</TabsTrigger>
            <TabsTrigger value="group">群组</TabsTrigger>
          </TabsList>
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
            <SidebarInput
              aria-label={`搜索${activeTabLabel}`}
              className="pl-8"
              onChange={(event) => onKeywordChange(event.target.value)}
              placeholder={`搜索${activeTabLabel}`}
              type="search"
              value={activeKeyword}
            />
          </div>
        </div>
        {directoryFeedback}
        <TabsContent
          className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3"
          value="user"
        >
          <div className="flex flex-col gap-2">
            <DirectorySectionCollapsible
              defaultOpen={contacts.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              count={contacts.length}
              title={organizationName}
            >
              <DirectoryList ariaLabel={`${organizationName} 联系人列表`}>
                {contacts.map((contact) => (
                  <ContactListItem
                    key={contact.id}
                    contact={contact}
                    canStartConversation={contact.id !== currentUserId}
                    size="sm"
                    selected={isDirectorySelection(
                      activeSelection,
                      "user",
                      contact.id
                    )}
                    onSelect={() => onSelect({ id: contact.id, type: "user" })}
                    onStartConversation={() =>
                      onStartContactConversation(contact)
                    }
                    startingConversation={
                      openingDirectoryItemKey ===
                      directoryItemKey("user", contact.id)
                    }
                  />
                ))}
                {contacts.length === 0 && (
                  <DirectoryEmptyState label={`${organizationName}联系人`} />
                )}
              </DirectoryList>
            </DirectorySectionCollapsible>
          </div>
        </TabsContent>
        <TabsContent
          className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3"
          value="app"
        >
          <div className="flex flex-col gap-2">
            <DirectorySectionCollapsible
              count={builtInApps.length}
              defaultOpen={builtInApps.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              title="内置应用"
            >
              <AppDirectoryList
                activeSelection={activeSelection}
                apps={builtInApps}
                ariaLabel="内置应用列表"
                onSelect={onSelect}
                onStartAppConversation={onStartAppConversation}
                openingDirectoryItemKey={openingDirectoryItemKey}
              />
            </DirectorySectionCollapsible>

            <DirectorySectionCollapsible
              count={ownedApps.length}
              defaultOpen={ownedApps.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              title="我的应用"
            >
              <AppDirectoryList
                activeSelection={activeSelection}
                apps={ownedApps}
                ariaLabel="我的应用列表"
                onSelect={onSelect}
                onStartAppConversation={onStartAppConversation}
                openingDirectoryItemKey={openingDirectoryItemKey}
              />
              <div className="px-2 pb-2">
                <Button
                  className="w-full"
                  onClick={() => setCreateAppDialogOpen(true)}
                  type="button"
                  variant="secondary"
                >
                  <Blocks />
                  创建应用
                </Button>
              </div>
            </DirectorySectionCollapsible>

            <DirectorySectionCollapsible
              count={otherApps.length}
              defaultOpen={otherApps.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              title="其他应用"
            >
              <AppDirectoryList
                activeSelection={activeSelection}
                apps={otherApps}
                ariaLabel="其他应用列表"
                onSelect={onSelect}
                onStartAppConversation={onStartAppConversation}
                openingDirectoryItemKey={openingDirectoryItemKey}
              />
            </DirectorySectionCollapsible>
          </div>
        </TabsContent>
        <TabsContent
          className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3"
          value="group"
        >
          <div className="flex flex-col gap-2">
            <DirectorySectionCollapsible
              count={joinedGroups.length}
              defaultOpen={joinedGroups.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              title="我加入的"
            >
              <GroupDirectoryList
                activeSelection={activeSelection}
                ariaLabel="我加入的群组列表"
                groups={joinedGroups}
                onSelect={onSelect}
                onStartGroupConversation={onStartGroupConversation}
                openingDirectoryItemKey={openingDirectoryItemKey}
              />
            </DirectorySectionCollapsible>

            <DirectorySectionCollapsible
              count={publicGroups.length}
              defaultOpen={publicGroups.length > 0}
              forceOpen={Boolean(activeKeyword.trim())}
              title="公开群组"
            >
              <GroupDirectoryList
                activeSelection={activeSelection}
                ariaLabel="公开群组列表"
                groups={publicGroups}
                onSelect={onSelect}
                onStartGroupConversation={onStartGroupConversation}
                openingDirectoryItemKey={openingDirectoryItemKey}
              />
            </DirectorySectionCollapsible>
          </div>
        </TabsContent>
      </Tabs>
      <CreateAppDialog
        currentUserId={currentUserId}
        onCreated={(credentials) => {
          setCreatedAppCredentials(credentials)
          onRefresh()
        }}
        onOpenChange={setCreateAppDialogOpen}
        open={createAppDialogOpen}
        users={appGrantUsers}
      />
      <AppCredentialsDialog
        credentials={createdAppCredentials}
        onCredentialsChange={(credentials) => {
          setCreatedAppCredentials(credentials)
          onRefresh()
        }}
        onOpenChange={(open) => {
          if (!open) {
            setCreatedAppCredentials(null)
          }
        }}
        open={createdAppCredentials !== null}
      />
    </Sidebar>
  )
}

function getDirectoryTabLabel(tab: DirectoryTab) {
  if (tab === "app") {
    return "应用"
  }

  if (tab === "group") {
    return "群组"
  }

  return "联系人"
}
