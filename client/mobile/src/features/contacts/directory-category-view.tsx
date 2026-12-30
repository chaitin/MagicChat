import { useMemo } from "react"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { AppHeader } from "@/components/navigation/app-header"
import type { ClientContacts } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { ContactDirectoryList } from "@/features/contacts/contact-directory-list"
import { buildDirectoryCategorySections, DIRECTORY_CATEGORY_TITLES, type DirectoryCategory, type DirectoryItem } from "@/features/contacts/contact-directory-model"
import { useXGUITheme } from "@/xgui"

export function DirectoryCategoryView({
  category, contacts, currentUserId, server, errorMessage, onBack, onItemPress, showPresence,
}: {
  category: DirectoryCategory | null
  contacts: ClientContacts
  currentUserId: string
  server: ServerTarget
  errorMessage?: string
  onBack: () => void
  onItemPress: (item: DirectoryItem) => void
  showPresence?: boolean
}) {
  const { colors } = useXGUITheme()
  const sections = useMemo(
    () =>
      category
        ? buildDirectoryCategorySections({
            category,
            contacts,
            currentUserId,
          })
        : [],
    [category, contacts, currentUserId]
  )
  const title = category ? DIRECTORY_CATEGORY_TITLES[category] : "通讯录"
  const footerNoun =
    category === "my-apps" || category === "all-apps" ? "应用" : "群组"

  return (
    <KeyboardAwareScreen
      contentBackground={colors.background0}
      edges={[]}
      scrollable={false}
    >
      <AppHeader onBackPress={onBack} title={title} />
      <ContactDirectoryList
        emptyLabel={title}
        errorMessage={errorMessage}
        footerNoun={footerNoun}
        onItemPress={onItemPress}
        sections={sections}
        server={server}
        showPresence={showPresence}
      />
    </KeyboardAwareScreen>
  )
}
