import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { useMemo, useState } from "react"
import { FlatList, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { PageHeader } from "@/components/navigation/page-header"
import type { ClientContacts, ContactUser } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { getContactDisplayName } from "@/domain/contacts/contact-display"
import { HalfScreenSearchInput, HalfScreenSelectionRow } from "@/features/conversation/half-screen-selection-controls"
import { ContactDirectoryAvatar } from "@/features/contacts/contact-directory-avatar"
import { buildDirectorySections } from "@/features/contacts/contact-directory-model"
import { useXGUITheme } from "@/xgui"

export type SelectionProps = {
  excludedUserIds?: string[]
  initialSelectedUserIds?: string[]
  onCancel: () => void
  onComplete: (userIds: string[]) => void
  submitting: boolean
  title: string
}

export function ContactMultiSelectView({
  excludedUserIds = [],
  initialSelectedUserIds = [],
  onCancel,
  onComplete,
  submitting,
  title,
  contacts,
  contactsError,
  currentUserId,
  isReady,
  server,
  showPresence = true,
}: SelectionProps & {
  contacts: ClientContacts
  contactsError: boolean
  currentUserId: string
  isReady: boolean
  server: ServerTarget
  showPresence?: boolean
}) {
  const insets = useSafeAreaInsets()
  const { colors } = useXGUITheme()
  const [keyword, setKeyword] = useState("")
  const [selectedIds, setSelectedIds] = useState(
    () => new Set(initialSelectedUserIds.map(normalizeId))
  )
  const excludedIds = useMemo(
    () =>
      new Set([
        normalizeId(currentUserId),
        ...excludedUserIds.map(normalizeId),
      ]),
    [excludedUserIds, currentUserId]
  )
  const selectableContacts = useMemo(
    () => ({
      ...contacts,
      users: contacts.users.filter(
        (user) => !excludedIds.has(normalizeId(user.id))
      ),
    }),
    [contacts, excludedIds]
  )
  const visibleUsers = useMemo(
    () =>
      buildDirectorySections({
        activeTab: "user",
        contacts: selectableContacts,
        currentUserId,
        keyword,
      }).flatMap((section) =>
        section.data.flatMap((item) =>
          item.type === "user" ? [item.value] : []
        )
      ),
    [keyword, selectableContacts, currentUserId]
  )
  const selectedUsers = selectableContacts.users.filter((user) =>
    selectedIds.has(normalizeId(user.id))
  )
  const canComplete = selectedUsers.length > 0 && !submitting

  function toggleUser(userId: string) {
    const normalizedId = normalizeId(userId)
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(normalizedId)) next.delete(normalizedId)
      else next.add(normalizedId)
      return next
    })
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background0 }]}>
      <PageHeader
        actionDisabled={!canComplete}
        actionLabel={
          selectedUsers.length > 0 ? `完成(${selectedUsers.length})` : "完成"
        }
        backIcon={ArrowLeft01Icon}
        backIconColor={colors.textPrimary}
        background={colors.background0}
        compactIconButtons
        onActionPress={() =>
          onComplete(selectedUsers.map((selectedUser) => selectedUser.id))
        }
        onBackPress={onCancel}
        primaryAction
        subtleButtonPress={false}
        title={title}
        titleColor={colors.textPrimary}
        titleFontSize={16}
      />

      <HalfScreenSearchInput
        onChangeText={setKeyword}
        placeholder="搜索"
        value={keyword}
      />

      <FlatList
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: insets.bottom + 16 },
        ]}
        data={visibleUsers}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(user) => user.id}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {!isReady
                ? "正在加载联系人…"
                : contactsError
                  ? "联系人加载失败"
                  : keyword.trim()
                    ? "没有找到相关联系人"
                    : "暂无可选择的联系人"}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const selected = selectedIds.has(normalizeId(item.id))
          return (
            <ContactSelectionRow
              server={server}
              showPresence={showPresence}
              onPress={() => toggleUser(item.id)}
              selected={selected}
              user={item}
            />
          )
        }}
      />
    </View>
  )
}

function ContactSelectionRow({
  onPress,
  selected,
  user,
  server,
  showPresence = true,
}: {
  onPress: () => void
  selected: boolean
  user: ContactUser
  server: ServerTarget
  showPresence?: boolean
}) {
  const displayName = getContactDisplayName(user)

  return (
    <HalfScreenSelectionRow
      accessibilityLabel={`${selected ? "取消选择" : "选择"}${displayName}`}
      checkbox
      checkboxPosition="end"
      leading={
        <ContactDirectoryAvatar
          entityId={user.id}
          avatar={user.avatar}
          name={displayName}
          online={showPresence ? user.online : undefined}
          server={server}
          size={32}
          type="user"
        />
      }
      onPress={onPress}
      selected={selected}
      title={displayName}
    />
  )
}

function normalizeId(value: string) {
  return value.toLocaleLowerCase()
}

const styles = StyleSheet.create({
  emptyState: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 64,
  },
  emptyText: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
  },
  listContent: {
    flexGrow: 1,
  },
  screen: {
    flex: 1,
  },
})
