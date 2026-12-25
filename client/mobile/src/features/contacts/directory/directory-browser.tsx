import { useCallback, useEffect, useMemo, useRef, useState } from "react"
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

// 只记当前 SDK 实例的成功时间，不额外缓存通讯录或跨登录复用。
const HOME_REFRESH_INTERVAL_MS = 5 * 60_000
const lastHomeRefresh = new WeakMap<DirectoryReader, number>()

function recentlyRefreshed(book: DirectoryReader) {
  const last = lastHomeRefresh.get(book)
  if (last === undefined) return false
  const elapsed = Date.now() - last
  return elapsed >= 0 && elapsed < HOME_REFRESH_INTERVAL_MS
}

type BrowserProps = {
  session: AccountScope<{ contacts: DirectoryReader }>
  server: ServerTarget
  onItemPress: (item: DirectoryItem) => void
  onBack: () => void
}

export function useDirectory(
  book: DirectoryReader,
  enabled: boolean,
  mode: "home" | "search" | "browse" = "browse",
) {
  const source = enabled ? book : null
  const [owner, setOwner] = useState(source)
  const [snapshot, setSnapshot] = useState<{
    contacts: ReturnType<typeof directoryContacts> | null
    state: "waiting" | "ready" | "unavailable"
  } | null>(null)
  const [status, setStatus] = useState<"idle" | "enter" | "manual" | "failed">("idle")
  const inFlight = useRef<Promise<unknown> | null>(null)
  const skippedEntry = useRef(false)
  if (owner !== source) {
    setOwner(source)
    setSnapshot(null)
    setStatus("idle")
  }

  const refresh = useCallback((trigger: "enter" | "manual" = "manual") => {
    if (!enabled || inFlight.current) return
    if (mode === "home" && trigger === "enter" && recentlyRefreshed(book)) {
      skippedEntry.current = true
      return
    }
    skippedEntry.current = false
    setStatus(trigger)
    const request = book.refresh()
    inFlight.current = request
    function finish(result: "idle" | "failed") {
      if (inFlight.current !== request) return
      inFlight.current = null
      if (result === "idle" && mode === "home") lastHomeRefresh.set(book, Date.now())
      setStatus(result)
    }
    void request.then(() => finish("idle"), () => finish("failed"))
  }, [book, enabled, mode])

  useEffect(() => {
    if (!enabled) return
    let live = true
    let first = true
    let details: AbortController | undefined
    let visible: ReturnType<typeof directoryContacts> | undefined
    // 重新挂载后先等本地快照；如果没有可用名单，不能因为时间戳而一直等待。
    function missingSnapshot() {
      if (!skippedEntry.current) return
      lastHomeRefresh.delete(book)
      refresh("enter")
    }
    // 刷新成功时 SDK 会通知原订阅重读，不需要重新订阅或先清空列表。
    const stop = book.watch(
      mode === "home" ? { kind: "all", initial: "local" } : { kind: "all" },
      (rows) => {
        if (!live) return
        details?.abort()
        const light = directoryContacts(rows)
        // 仅在同一次首页订阅内沿用仍在名单中的邮箱。移除或待核验的行不会带回旧资料。
        if (mode === "home" && visible?.users.length && light.users.length) {
          const emails = new Map(visible.users.map((user) => [user.id, user.email]))
          for (const user of light.users) user.email = emails.get(user.id) ?? ""
        }
        // 本地名单可能只有 ID。刷新成功后的资料由同一订阅稍后交付。
        const pending = mode === "home" && !light.users.length && rows.some((r) => r.type === "user" && r.pending)
        if (first && pending) missingSnapshot()
        const state = pending ? (first ? "waiting" : "unavailable") : "ready"
        first = false
        visible = light
        setSnapshot({ contacts: light, state })
        if (mode !== "browse" && light.users.length) {
          const request = new AbortController()
          details = request
          void hydrateDirectory(book, light, request.signal).then((value) => {
            if (!live || request.signal.aborted || value === light) return
            visible = value
            setSnapshot({ contacts: value, state })
          })
        }
      },
      (error) => {
        if (!live) return
        details?.abort()
        const missing = (error as { code?: string })?.code === "directory_not_ready"
        if (missing && first) missingSnapshot()
        // 新账号可能先打开搜索或建群。仅在没有任何目录时初始化一次。
        if (missing && first && mode !== "home") refresh("enter")
        const waiting = first && (missing || mode === "home")
        first = false
        setSnapshot((previous) => previous?.state === "ready"
          ? previous
          : { contacts: previous?.contacts ?? null, state: waiting ? "waiting" : "unavailable" })
      },
    )
    return () => {
      live = false
      inFlight.current = null
      skippedEntry.current = false
      details?.abort()
      stop()
    }
  }, [book, enabled, mode, refresh])

  const current = owner === source ? snapshot : null
  const refreshing = status === "manual" || status === "enter"
  // 刷新可能先于本地读取失败，首个读取结果到达前不要闪出错误。
  const loading = !current || (current.state !== "ready" && refreshing) ||
    (current.state === "waiting" && status !== "failed")
  return {
    contacts: current?.contacts ?? null,
    loading,
    errorMessage: !loading && current?.state !== "ready" ? "通讯录暂时无法加载" : undefined,
    refreshing,
    pulling: status === "manual",
    refresh,
  }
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
                onPress={() => refresh()}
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
