import { useEffect, useMemo, useState } from "react"
import { UserRoundPlus } from "lucide-react-native"
import { Pressable, View } from "react-native"
import { CompactIconButton } from "@/components/buttons/compact-icon-button"
import { ContentState } from "@/components/feedback/content-state"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { Text } from "@/components/mi-sans-text"
import { AppHeader } from "@/components/navigation/app-header"
import type { ServerTarget } from "@/core/server-target"
import { DirectoryCategoryView } from "@/features/contacts/directory-category-view"
import { ContactDirectoryList } from "@/features/contacts/contact-directory-list"
import type { DirectoryCategory, DirectoryItem } from "@/features/contacts/contact-directory-model"
import { ContactsView } from "@/features/contacts/contacts-view"
import { XGUIFilledSearchBar, useXGUITheme } from "@/xgui"
import type { AccountScope, SDKClient, DirectoryEntry } from "@/adapters/sdk/contracts"
import { directoryContacts, hydrateDirectory, memberSections } from "./directory-model"

type DirectoryReader = Pick<SDKClient["contacts"], "watch" | "getUsers" | "refresh">

type BrowserProps = {
  session: AccountScope<{ contacts: DirectoryReader }>
  server: ServerTarget
  onItemPress: (item: DirectoryItem) => void
  onBack: () => void
}

export function useDirectory(book: DirectoryReader, enabled: boolean, withContacts = false) {
  const [contacts, setContacts] = useState<ReturnType<typeof directoryContacts> | null>(null)
  const [readError, setReadError] = useState("")
  const [refreshError, setRefreshError] = useState("")
  const [refreshing, setRefreshing] = useState(true)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let live = true
    let details: AbortController | undefined
    // 先订阅已有快照，目录刷新成功会触发 SDK 重读；断网时保留本账号上次成功的目录。
    const stop = book.watch(
      { kind: "all" },
      (rows) => {
        if (!live) return
        details?.abort()
        const light = directoryContacts(rows)
        setContacts(light)
        if (withContacts && light.users.length) {
          const request = new AbortController()
          details = request
          void hydrateDirectory(book, light, request.signal).then((value) => {
            if (live && !request.signal.aborted) setContacts(value)
          })
        }
        setReadError(rows.some((r) => r.pending) ? "部分资料尚未加载，请稍后刷新。" : "")
      },
      (error) => {
        details?.abort()
        if (live && (error as { code?: string })?.code !== "directory_not_ready")
          setReadError("读取通讯录失败，请刷新。")
      },
    )
    void book
      .refresh()
      .then(
        () => {
          if (live) setRefreshError("")
        },
        () => {
          if (live) setRefreshError("刷新失败，请检查网络。已有目录仍可查看。")
        },
      )
      .finally(() => {
        if (live) setRefreshing(false)
      })
    return () => {
      live = false
      details?.abort()
      stop()
    }
  }, [book, revision, enabled, withContacts])

  const errorMessage = refreshError || readError || undefined
  function refresh() {
    setRefreshing(true)
    setRevision((n) => n + 1)
  }
  return { contacts, errorMessage, refreshing, refresh }
}

export function DirectoryBrowser({
  session,
  server,
  category,
  onBack,
  onItemPress,
  onCategory,
  onCreate,
  directory: { contacts, errorMessage, refreshing, refresh },
}: BrowserProps & {
  category: DirectoryCategory | "search" | null
  onCategory: (category: DirectoryCategory | "search") => void
  onCreate: () => void
  directory: ReturnType<typeof useDirectory>
}) {
  const { colors } = useXGUITheme()
  const props = {
    contacts: contacts ?? { users: [], groups: [], apps: [] },
    currentUserId: session.account.userId,
    server,
    onItemPress,
    showPresence: false,
    errorMessage,
  }
  return (
    <>
      <View style={{ flex: 1, display: category ? "none" : "flex" }}>
        <AppHeader
          title="通讯录"
          onBackPress={onBack}
          headerAction={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <CompactIconButton
                accessibilityLabel="创建群聊"
                icon={UserRoundPlus}
                iconSize={22}
                buttonSize={34}
                disabled={!contacts}
                onPress={onCreate}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="刷新通讯录"
                disabled={refreshing}
                hitSlop={{ top: 8, bottom: 8 }}
                onPress={refresh}
              >
                <Text style={{ color: refreshing ? colors.textSecondary : colors.link }}>
                  {refreshing ? "…" : "刷新"}
                </Text>
              </Pressable>
            </View>
          }
        />
        {!contacts ? (
          <ContentState loading={!errorMessage} message={errorMessage || "正在加载通讯录"} />
        ) : (
          <ContactsView {...props} onEntryPress={onCategory} onSearchPress={() => onCategory("search")} />
        )}
      </View>
      {category === "search" ? (
        <DirectorySearch session={session} server={server} onItemPress={onItemPress} onBack={onBack} />
      ) : category ? (
        <DirectoryCategoryView {...props} category={category} onBack={onBack} />
      ) : null}
    </>
  )
}

export function DirectorySearch({
  session,
  server,
  onItemPress,
  onBack,
  groupId,
}: BrowserProps & { groupId?: string }) {
  const [input, setInput] = useState("")
  const [result, setResult] = useState<{ query: string; rows: DirectoryEntry[]; failed?: boolean } | null>(
    null,
  )
  const query = groupId ? "" : input.trim()
  const book = session.client.contacts
  useEffect(() => {
    if (!groupId && !query) return
    let live = true
    let stop: (() => void) | undefined
    function start() {
      stop = book.watch(
        groupId ? { kind: "members", groupId } : { kind: "all", keyword: query },
        (rows) => {
          if (live) setResult({ query, rows })
        },
        () => {
          if (live) setResult({ query, rows: [], failed: true })
        },
      )
    }
    if (groupId) start()
    const timer = groupId ? undefined : setTimeout(start, 250)
    return () => {
      live = false
      clearTimeout(timer)
      stop?.()
    }
  }, [book, groupId, query])
  const current = result?.query === query ? result : null
  const sections = useMemo(() => {
    if (!current) return []
    if (groupId) return memberSections(current.rows, input)
    const { users, groups, apps } = directoryContacts(current.rows)
    const data: DirectoryItem[] = [
      ...users.map((value) => ({ key: "user:" + value.id, type: value.type, value })),
      ...groups.map((value) => ({ key: "group:" + value.id, type: value.type, value })),
      ...apps.map((value) => ({ key: "app:" + value.id, type: value.type, value })),
    ]
    return [{ count: data.length, data }]
  }, [current, groupId, input])
  return (
    <KeyboardAwareScreen edges={[]} scrollable={false}>
      <AppHeader title={groupId ? "群成员" : "搜索通讯录"} onBackPress={onBack} />
      <XGUIFilledSearchBar
        value={input}
        autoFocus={!groupId}
        placeholder={groupId ? "搜索群成员或角色" : "搜索联系人、应用和群组"}
        onChangeText={setInput}
        onCancel={onBack}
      />
      {!groupId && !query ? null : !current ? (
        <ContentState loading message="正在加载" />
      ) : current.failed ? (
        <ContentState message="资料加载失败，请返回重试。" />
      ) : (
        <ContactDirectoryList
          emptyLabel={groupId ? "群成员" : "结果"}
          footerNoun={groupId ? "成员" : "结果"}
          sections={sections}
          onItemPress={onItemPress}
          server={server}
          showPresence={false}
        />
      )}
    </KeyboardAwareScreen>
  )
}
