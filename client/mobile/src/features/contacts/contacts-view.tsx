import { useMemo } from "react"
import { ContentState } from "@/components/feedback/content-state"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import type { ClientContacts } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { ContactDirectoryHomeHeader, type ContactDirectoryHomeEntry } from "@/features/contacts/contact-directory-home-header"
import { ContactDirectoryList } from "@/features/contacts/contact-directory-list"
import { buildDirectorySections, type DirectoryCategory, type DirectoryItem } from "@/features/contacts/contact-directory-model"
import { useXGUITheme } from "@/xgui"

export function ContactsView({
  contacts, server, currentUserId, errorMessage, onItemPress, onEntryPress, onSearchPress, showPresence,
  loading = false, refreshing = false, onRefresh,
}: {
  contacts: ClientContacts
  server: ServerTarget
  currentUserId: string
  errorMessage?: string
  loading?: boolean
  refreshing?: boolean
  onRefresh?: () => void
  onItemPress: (item: DirectoryItem) => void
  onEntryPress: (category: DirectoryCategory) => void
  onSearchPress: () => void
  showPresence?: boolean
}) {
  const { colors } = useXGUITheme()
  const sections = useMemo(
    () =>
      buildDirectorySections({
        activeTab: "user",
        contacts,
        currentUserId,
        keyword: "",
      }),
    [contacts, currentUserId]
  )
  const entries = useMemo<ContactDirectoryHomeEntry[]>(
    () => [
      {
        category: "my-apps",
        count: contacts.apps.filter(
          (app) =>
            app.creatorUserId?.toLocaleLowerCase() ===
            currentUserId.toLocaleLowerCase()
        ).length,
        label: "我的应用",
      },
      {
        category: "all-apps",
        count: contacts.apps.length,
        label: "所有应用",
      },
      {
        category: "joined-groups",
        count: contacts.groups.filter((group) => group.joined).length,
        label: "我加入的群组",
      },
      {
        category: "public-groups",
        count: contacts.groups.filter(
          (group) => group.visibility === "public"
        ).length,
        label: "公开群组",
      },
    ],
    [contacts.apps, contacts.groups, currentUserId]
  )

  return (
    <KeyboardAwareScreen
      contentBackground={colors.background0}
      edges={[]}
      scrollable={false}
    >
      <ContactDirectoryList
        emptyLabel="联系人"
        emptyState={
          <ContentState
            loading={loading && !refreshing}
            message={errorMessage ?? (loading ? "正在加载通讯录" : "暂无联系人")}
          />
        }
        onRefresh={onRefresh}
        refreshing={refreshing}
        footerNoun="联系人"
        listHeader={
          <ContactDirectoryHomeHeader
            entries={entries}
            showCounts={!loading && !errorMessage}
            onEntryPress={onEntryPress}
            onSearchPress={onSearchPress}
          />
        }
        onItemPress={onItemPress}
        sections={sections}
        server={server}
        showPresence={showPresence}
      />
    </KeyboardAwareScreen>
  )
}
