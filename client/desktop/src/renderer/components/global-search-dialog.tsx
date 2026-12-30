import { useEffect, useRef, useState } from "react"
import { Loading03Icon, Search01Icon } from "@hugeicons/core-free-icons"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { formatMentionText, type MentionLabelResolver } from "@/lib/message-mentions"
import { cloudKeywordProblem } from "../../shared/sdk-office"
import type {
  LocalSearchCategory,
  LocalSearchMessageResult,
  LocalSearchResponse,
  LocalSearchResult,
  LocalSearchSection,
} from "../../shared/account-data"

type SearchCategory = LocalSearchCategory | "cloud"
type SearchOutcome =
  | { local: LocalSearchResponse }
  | { cloud: LocalSearchMessageResult[] }
  | { error: string }

const SEARCH_CATEGORIES: Array<{ value: SearchCategory; label: string }> = [
  { value: "all", label: "综合" },
  { value: "contacts", label: "联系人" },
  { value: "apps", label: "应用" },
  { value: "groups", label: "群聊" },
  { value: "messages", label: "聊天记录" },
  { value: "cloud", label: "聊天记录（云端）" },
]

const RESULT_SECTIONS = [
  { value: "contacts", label: "联系人" },
  { value: "apps", label: "应用" },
  { value: "groups", label: "群聊" },
  { value: "messages", label: "聊天记录" },
] as const

export function GlobalSearchDialog({
  open,
  targetId,
  theme,
  mentionLabelResolver,
  onOpenChange,
  onSelectResult,
  onResultCloseAutoFocus,
}: {
  open: boolean
  targetId: string
  theme: "light" | "dark"
  mentionLabelResolver: MentionLabelResolver
  onOpenChange: (open: boolean) => void
  onSelectResult: (result: LocalSearchResult) => void
  onResultCloseAutoFocus: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedResultRef = useRef(false)
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [category, setCategory] = useState<SearchCategory>("all")
  const [outcome, setOutcome] = useState<SearchOutcome>()
  const keyword = query.trim()
  const cloud = category === "cloud"
  const problem = cloud ? cloudKeywordProblem(keyword) : ""
  const results = outcome && "local" in outcome ? outcome.local : null

  useEffect(() => {
    if (!open) {
      setQuery("")
      setDebouncedQuery("")
      setCategory("all")
      setOutcome(undefined)
      return
    }
    if (!keyword || debouncedQuery === keyword) return
    const timer = window.setTimeout(() => setDebouncedQuery(keyword), 500)
    return () => window.clearTimeout(timer)
  }, [open, keyword, debouncedQuery])

  useEffect(() => {
    if (!open || !debouncedQuery || debouncedQuery !== keyword || problem) return
    let live = true
    let cancel: (() => void) | undefined
    async function search(): Promise<SearchOutcome> {
      const desktop = window.desktop
      if (!desktop) return { error: "桌面服务暂不可用" }
      if (category === "cloud") {
        const api = desktop.sdkOffice
        if (!api) return { error: "云端搜索暂不可用" }
        const request = { targetId, requestId: crypto.randomUUID() }
        cancel = () => void api.cancelCloudSearch(request).catch(() => {})
        const reply = await api.searchCloud({ ...request, keyword })
        if (reply.ok) return { cloud: reply.data }
        return {
          error:
            reply.error.code === "offline" ? "当前离线，无法搜索云端聊天记录" : reply.error.message,
        }
      }
      const reply = await desktop.accountData.searchLocal({ targetId, query: keyword, category })
      return reply.ok ? { local: reply.data } : { error: reply.error.message }
    }
    void search()
      .then((value) => {
        cancel = undefined
        if (live) setOutcome(value)
      })
      .catch(() => {
        if (live)
          setOutcome({
            error: category === "cloud" ? "云端搜索失败，请稍后重试" : "本地搜索失败，请重试",
          })
      })
    return () => {
      live = false
      cancel?.()
    }
  }, [category, debouncedQuery, keyword, open, problem, targetId])

  useEffect(() => {
    if (!open || !cloud) return
    return window.desktop?.reader?.onChanged((event) => {
      if (event.targetId !== targetId || event.type !== "invalidated" || !event.lostAccess) return
      setOutcome((last) =>
        last && "cloud" in last
          ? { cloud: last.cloud.filter((item) => item.conversationId !== event.conversationId) }
          : last,
      )
    })
  }, [cloud, open, targetId])

  function selectCategory(value: string) {
    if (value === category) return
    setOutcome(undefined)
    // 切换分类立即使用当前输入，不把上一个防抖周期的关键词发给服务器。
    setDebouncedQuery(keyword)
    setCategory(value as SearchCategory)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  function selectResult(result: LocalSearchResult) {
    selectedResultRef.current = true
    onSelectResult(result)
    onOpenChange(false)
  }

  const visibleSections =
    category === "all"
      ? RESULT_SECTIONS
      : RESULT_SECTIONS.filter((section) => section.value === category)
  let resultCount = 0
  if (results) {
    for (const section of visibleSections) resultCount += results[section.value].items.length
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => {
        if (selectedResultRef.current) {
          event.preventDefault()
          onResultCloseAutoFocus()
        }
        selectedResultRef.current = false
      }}
      title="搜索"
      description="搜索联系人、应用、群聊和聊天记录"
      className="top-1/2! h-[65vh] max-h-[35rem] -translate-y-1/2! sm:max-w-2xl"
    >
      <Command
        label={cloud ? "搜索云端聊天记录" : "搜索本地内容"}
        shouldFilter={false}
        loop
        className="rounded-none! p-0"
      >
        <CommandInput
          ref={inputRef}
          value={query}
          autoFocus
          placeholder={cloud ? "搜索最近一年的聊天记录" : "搜索"}
          wrapperClassName="border-b p-0!"
          inputGroupClassName="h-11! rounded-none! border-0! bg-transparent! px-3 shadow-none!"
          iconClassName="size-4 opacity-60"
          className="pl-3! text-sm leading-4"
          onValueChange={(value) => {
            setQuery(value)
            setDebouncedQuery("")
            setOutcome(undefined)
          }}
        />
        <Tabs
          value={category}
          activationMode="manual"
          className="gap-0 border-b"
          onValueChange={selectCategory}
        >
          <TabsList
            variant="line"
            className="no-scrollbar h-9 w-full justify-start gap-1 overflow-x-auto rounded-none px-3 py-0"
          >
            {SEARCH_CATEGORIES.filter(
              (item) => item.value !== "cloud" || window.desktop?.sdkOffice?.searchCloud,
            ).map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                className="h-9 flex-none rounded-none border-x-0! border-t-0! border-b-2! border-b-transparent! px-3 after:hidden data-[state=active]:border-b-foreground!"
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {cloud && (
          <p className="shrink-0 px-4 pt-3 text-xs text-muted-foreground">
            关键词将发送至当前服务器，仅搜索最近一年，最多显示 10 条结果。
          </p>
        )}
        <ScrollArea
          key={category}
          className="min-h-0 flex-1"
          viewportClassName="[&>div]:block! [&>div]:h-full! [&>div]:w-full!"
        >
          {!keyword || problem ? (
            <SearchState icon={Search01Icon} description={problem || "输入关键词开始搜索"} />
          ) : !outcome ? (
            <SearchState
              icon={Loading03Icon}
              description={cloud ? "正在搜索云端聊天记录" : "正在搜索"}
              loading
            />
          ) : "error" in outcome ? (
            <SearchState icon={Search01Icon} description={outcome.error} />
          ) : "cloud" in outcome ? (
            outcome.cloud.length ? (
              <CommandList className="max-h-none overflow-visible">
                <SearchResultSection
                  definition={{ value: "messages", label: "聊天记录（云端）" }}
                  section={{ items: outcome.cloud, hasMore: false }}
                  targetId={targetId}
                  theme={theme}
                  mentionLabelResolver={mentionLabelResolver}
                  onSelect={selectResult}
                />
              </CommandList>
            ) : (
              <SearchState icon={Search01Icon} description="未找到相关云端聊天记录" />
            )
          ) : results && resultCount > 0 ? (
            <CommandList className="max-h-none overflow-visible">
              {results.directoryError && (
                <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
                  {results.directoryError}。仅显示本地聊天记录。
                </p>
              )}
              {visibleSections.map((definition) => (
                <SearchResultSection
                  key={definition.value}
                  definition={definition}
                  section={results[definition.value]}
                  targetId={targetId}
                  theme={theme}
                  mentionLabelResolver={mentionLabelResolver}
                  onMore={category === "all" ? selectCategory : undefined}
                  onSelect={selectResult}
                />
              ))}
            </CommandList>
          ) : results?.directoryError ? (
            <SearchState
              icon={Search01Icon}
              description={"未找到相关聊天记录。" + results.directoryError}
            />
          ) : (
            <SearchState icon={Search01Icon} description="未找到相关内容" />
          )}
        </ScrollArea>
      </Command>
    </CommandDialog>
  )
}

function SearchResultSection({
  definition,
  section,
  targetId,
  theme,
  mentionLabelResolver,
  onMore,
  onSelect,
}: {
  definition: { value: Exclude<LocalSearchCategory, "all">; label: string }
  section: LocalSearchSection<LocalSearchResult>
  targetId: string
  theme: "light" | "dark"
  mentionLabelResolver: MentionLabelResolver
  onMore?: (category: string) => void
  onSelect: (result: LocalSearchResult) => void
}) {
  if (!section.items.length) return null
  return (
    <CommandGroup
      heading={definition.label}
      className="px-2 [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-1 [&_[cmdk-group-items]]:rounded-lg [&_[cmdk-group-items]]:bg-xgui-background-1 [&_[cmdk-group-items]]:p-1"
    >
      {section.items.map((result) => (
        <SearchResultItem
          key={`${result.kind}:${result.id}`}
          result={result}
          targetId={targetId}
          theme={theme}
          mentionLabelResolver={mentionLabelResolver}
          onSelect={() => onSelect(result)}
        />
      ))}
      {onMore && section.hasMore && (
        <CommandItem
          value={`more:${definition.value}`}
          className="min-h-7 justify-center py-1! text-xgui-link! data-[selected=true]:bg-xgui-background-0! data-[selected=true]:text-xgui-link! [&>svg:last-child]:hidden"
          onSelect={() => onMore(definition.value)}
        >
          <span className="text-xs text-xgui-link!">查看更多</span>
        </CommandItem>
      )}
    </CommandGroup>
  )
}

function SearchResultItem({
  result,
  targetId,
  theme,
  mentionLabelResolver,
  onSelect,
}: {
  result: LocalSearchResult
  targetId: string
  theme: "light" | "dark"
  mentionLabelResolver: MentionLabelResolver
  onSelect: () => void
}) {
  const presentation = resultPresentation(result, mentionLabelResolver)
  const avatarType = result.kind === "message" ? result.conversationAvatarType : result.avatarType
  const avatarId = result.kind === "message" ? result.conversationAvatarId : result.avatarId
  return (
    <CommandItem
      value={`${result.kind}:${result.id}:${presentation.title}`}
      className="data-[selected=true]:bg-xgui-background-0! [&>svg:last-child]:hidden"
      onSelect={onSelect}
    >
      <EntityAvatar
        targetId={targetId}
        type={avatarType}
        id={avatarId}
        theme={theme}
        label={presentation.title}
        size={32}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="min-w-0 flex-1 truncate">{presentation.title}</span>
          {presentation.meta && (
            <span className="shrink-0 text-xs font-normal text-muted-foreground">
              {presentation.meta}
            </span>
          )}
        </span>
        {presentation.description && (
          <span className="block truncate text-xs text-muted-foreground">
            {presentation.description}
          </span>
        )}
      </span>
    </CommandItem>
  )
}

function resultPresentation(result: LocalSearchResult, mentionLabelResolver: MentionLabelResolver) {
  if (result.kind === "contact") {
    const title = result.nickname || result.name
    return {
      title,
      description: result.nickname ? result.name || result.email : result.email || result.phone,
      meta: "",
    }
  }
  if (result.kind === "app") {
    return { title: result.name, description: result.description, meta: "" }
  }
  if (result.kind === "group") {
    return { title: result.name, description: `${result.memberCount} 人`, meta: "" }
  }
  return {
    title: result.conversationName || "群聊",
    description: `${result.senderName || "成员"}：${formatMentionText(result.summary, mentionLabelResolver)}`,
    meta: formatSearchTime(result.createdAt),
  }
}

function SearchState({
  icon,
  description,
  loading = false,
}: {
  icon: typeof Search01Icon
  description: string
  loading?: boolean
}) {
  return (
    <Empty className="min-h-full gap-6 p-10">
      <EmptyHeader className="gap-4">
        <EmptyMedia variant="icon" className="size-14 rounded-2xl">
          <HugeiconsIcon
            icon={icon}
            className={`size-8 ${loading ? "animate-spin" : ""}`}
            aria-hidden
          />
        </EmptyMedia>
        <EmptyDescription className="text-base">{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

function formatSearchTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(date)
  }
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(date)
}
