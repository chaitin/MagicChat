import { useMemo, type ReactElement } from "react"
import { SectionList, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"

import { ContentState } from "@/components/feedback/content-state"
import type { ContactApp, ContactGroup, ContactUser } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { getContactDisplayName } from "@/domain/contacts/contact-display"
import { ContactDirectoryAvatar } from "@/features/contacts/contact-directory-avatar"
import { ConversationAvatar } from "@/features/messages/conversation-avatar"
import { useLivePresence } from "@/features/contacts/live-presence"
import type { GlobalSearchResult } from "@/features/search/search-model"
import { XGUIListItem, useXGUITheme } from "@/xgui"

type SearchResultSection = {
  data: GlobalSearchResult[]
  title: string
}

export function SearchResultList({
  footer,
  onEndReached,
  showPresence = true,
  onResultPress,
  results,
  server,
}: {
  footer?: ReactElement | null
  onEndReached?: () => void
  showPresence?: boolean
  onResultPress: (result: GlobalSearchResult) => void
  results: GlobalSearchResult[]
  server: ServerTarget
}) {
  const { colors } = useXGUITheme()
  const sections = useMemo<SearchResultSection[]>(
    () =>
      [
        {
          data: results.filter((result) => result.type === "contact"),
          title: "通讯录",
        },
        {
          data: results.filter((result) => result.type === "message"),
          title: "聊天记录",
        },
      ].filter((section) => section.data.length > 0),
    [results]
  )

  return (
    <SectionList<GlobalSearchResult, SearchResultSection>
      contentContainerStyle={
        results.length === 0
          ? [styles.content, styles.emptyContent]
          : styles.content
      }
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      keyExtractor={(result) => result.key}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.1}
      ListFooterComponent={footer}
      ListEmptyComponent={<ContentState message="没有匹配的结果" />}
      renderSectionHeader={({ section }) => (
        <View
          style={[
            styles.sectionHeader,
            { backgroundColor: colors.background0 },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
            {section.title}
          </Text>
        </View>
      )}
      renderItem={({ index, item }) => (
        <SearchResultItem
          showPresence={showPresence}
          onPress={() => onResultPress(item)}
          result={item}
          separator={index > 0}
          server={server}
        />
      )}
      sections={sections}
      showsVerticalScrollIndicator={false}
      style={styles.list}
    />
  )
}

function SearchResultItem({
  showPresence,
  onPress,
  result,
  separator,
  server,
}: {
  onPress: () => void
  showPresence: boolean
  result: GlobalSearchResult
  separator: boolean
  server: ServerTarget
}) {
  const peer = result.type === "contact" && !showPresence ? result.contact : null
  const liveOnline = useLivePresence(peer?.type ?? "group", peer?.id ?? "")
  if (result.type === "message") {
    const { conversation } = result
    return (
      <XGUIListItem
        accessibilityLabel={"定位聊天记录 " + conversation.name}
        description={result.message.summary}
        leading={
          <ConversationAvatar
            conversation={conversation}
            server={server}
          />
        }
        onPress={onPress}
        separator={separator}
        title={conversation.name}
      />
    )
  }

  const { contact } = result
  const displayName = contact.type === "user" ? getContactDisplayName(contact) : contact.name
  return (
    <XGUIListItem
      accessibilityLabel={`查看${getContactTypeLabel(contact.type)} ${displayName}`}
      description={getContactSubtitle(contact)}
      leading={
        <ContactDirectoryAvatar
          entityId={contact.id}
          avatar={contact.avatar}
          name={displayName}
          online={contact.type === "group" ? undefined : showPresence ? contact.online : liveOnline}
          server={server}
          type={contact.type}
        />
      }
      onPress={onPress}
      separator={separator}
      title={displayName}
    />
  )
}

function getContactSubtitle(
  contact: ContactApp | ContactGroup | ContactUser
) {
  if (contact.type === "user") return contact.email ? "联系人 · " + contact.email : "联系人"
  if (contact.type === "app") {
    return `应用 · ${contact.description.trim() || "智能应用"}`
  }
  return `群组 · ${contact.memberCount} 人`
}

function getContactTypeLabel(type: "app" | "group" | "user") {
  if (type === "app") return "应用"
  if (type === "group") return "群组"
  return "联系人"
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingBottom: 16,
  },
  emptyContent: {
    justifyContent: "center",
  },
  list: {
    flex: 1,
  },
  sectionHeader: {
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: 16,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
})
