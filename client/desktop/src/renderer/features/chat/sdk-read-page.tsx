import { UIMessageCard } from "./ui-message"
import { MessageBodyContent } from "./message-bodies/message-body-content"
import { SdkBubbleTarget } from "./message-bodies/context"
import { MeetingsHome } from "../rtc/meetings-home"
import { openDocumentEvent, type OpenDocumentDetail } from "../documents/document-navigation"
import { DocumentsPage } from "../documents/documents-page"
import { DesktopRTC } from "../rtc/desktop-rtc"
import {
  Activity,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react"
import { ClientAppDialog } from "../contacts/client-app-dialog"
import { unwrap } from "../contacts/sdk-directory"
import { ContactsPage } from "../contacts/contacts-page"
import { observeContactDirectory, type DirectorySnapshot } from "../contacts/contact-directory"
import { ProjectsPage } from "../projects/projects-page"
import { ProjectCreateDialog } from "../projects/project-create-dialog"
import { CreateGroupConversationDialog } from "./components/create-group-conversation-dialog"
import { NamecardDialogHost } from "@/components/send-namecard-button"
import type { ContactLinkTarget } from "../../../../../shared/contact-links"
import { OpenProject } from "./message-bodies/context"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { SdkConversation } from "./sdk-conversation"
import { focusVisibleMessage } from "./use-chat-viewport"
import { conversationRow, displayReply, sidebarConversations } from "./sdk-display-model"
import { AppRail, SectionPlaceholder, type AppSection } from "./components/app-navigation"
import { ConversationSidebar } from "./components/conversation-sidebar"
import { hasUnmutedUnreadConversations } from "./conversation-unread"
import type { DesktopContactDirectory, LocalSearchResult } from "../../../shared/account-data"
import ReactMarkdown from "react-markdown"
import {
  Search01Icon,
  FlashIcon,
  RefreshIcon,
  NotificationOff01Icon,
  PinIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import type { Connection } from "../../../shared/auth"
import type {
  ForwardItem,
  ReadBridge,
  ReadMessage,
  ReadRoom,
  ReadScope,
} from "../../../shared/sdk-chat"
import type { ChatTarget } from "../../../shared/sdk-compose"
import { Attachment, CacheButton, RoomAvatar } from "./sdk-attachment"
import { useSdkReader } from "./use-sdk-reader"
import { HistoryTools, SessionTools, StickerImage } from "./sdk-conversation-tools"
import { MessageControls, Poll, Reactions, TopicControl, type Tools } from "./sdk-message-tools"
import { ChartBody } from "./message-bodies/chart-body"
import { PendingBubble, type SdkComposerHandle } from "./sdk-composer"

const kind = { direct: "私聊", app: "应用", topic: "话题", group: "群聊" }
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})
const day = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" })
function stamp(value: string | number | null, full = false) {
  if (!value) return ""
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ""
  const today = new Date().toDateString() === date.toDateString()
  return today ? clock.format(date) : day.format(date) + (full ? " " + clock.format(date) : "")
}
function ConversationAvatar({
  room,
  scope,
  size,
  theme,
}: {
  room: ReadRoom
  scope: ReadScope | null
  size: number
  theme: "light" | "dark"
}) {
  const asset = room.avatarKey
  const type = room.entity?.type ?? (room.kind === "direct" ? "user" : room.kind)
  return (
    <EntityAvatar
      targetId={scope?.targetId ?? ""}
      type={type}
      id={room.entity?.id ?? room.id}
      label={room.title + "头像"}
      size={size}
      theme={theme}
      renderImage={(fallback) =>
        asset && scope ? (
          <RoomAvatar key={asset} scope={scope} asset={asset} fallback={fallback} />
        ) : (
          fallback
        )
      }
    />
  )
}
function RoomRow({
  scope,
  theme,
  room,
  selected,
  onClick,
}: {
  scope: ReadScope | null
  theme: "light" | "dark"
  room: ReadRoom
  selected: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-muted focus-visible:outline-ring",
        room.kind === "topic" && "pl-8",
        selected && "bg-primary/10 hover:bg-primary/10",
      )}
    >
      <ConversationAvatar
        room={room}
        scope={scope}
        size={room.kind === "topic" ? 28 : 40}
        theme={theme}
      />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{room.title}</span>
          {room.pinned && (
            <HugeiconsIcon
              icon={PinIcon}
              className="size-3 text-muted-foreground"
              aria-label="置顶"
            />
          )}
          {room.muted && (
            <HugeiconsIcon
              icon={NotificationOff01Icon}
              className="size-3 text-muted-foreground"
              aria-label="免打扰"
            />
          )}
          <time className="ml-auto shrink-0 text-xs text-muted-foreground">{stamp(room.time)}</time>
        </span>
        <span className="flex items-center gap-2">
          <span className="flex-1 truncate text-xs text-muted-foreground">
            {room.mentioned && <span className="text-destructive">[有人提到我] </span>}
            {room.summary || "暂无消息"}
          </span>
          {room.unread > 0 && (
            <span
              aria-label={room.unread + " 条未读"}
              className={cn(
                "min-w-5 rounded-full px-1.5 text-center text-xs leading-5",
                room.muted ? "bg-muted text-muted-foreground" : "bg-destructive text-white",
              )}
            >
              {room.unread > 99 ? "99+" : room.unread}
            </span>
          )}
        </span>
      </span>
    </button>
  )
}
function RecordContent({
  row,
  scope,
  tools,
}: {
  row: ReadMessage | ForwardItem
  scope: ChatTarget
  tools?: Tools
}) {
  if (row.rich?.type === "ui")
    return (
      <UIMessageCard
        body={row.rich}
        scope={scope}
        assets={row.uiAssets}
        choice={"uiChoice" in row ? row.uiChoice : undefined}
        messageId={"id" in row ? row.id : undefined}
        canRespond={Boolean(tools?.room.canSend)}
        onSubmitChoice={
          tools && "id" in row
            ? async (optionIds) => {
                const result = await tools.writer.vote({
                  ...tools.target,
                  messageId: row.id,
                  optionIds,
                })
                if (!result.ok) throw Error(result.error.message)
              }
            : undefined
        }
      />
    )
  const chart = row.rich?.type === "chart" ? row.rich : undefined
  if (row.rich?.type === "card" || row.rich?.type === "link")
    return <SdkBubbleTarget.Provider value={scope}><MessageBodyContent body={row.rich} targetId={scope.targetId} /></SdkBubbleTarget.Provider>
  if (row.bundle?.length) {
    const preview = row.bundle[0]
    return (
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            aria-label={"查看合并转发，" + row.bundle.length + " 条消息"}
            className="grid w-72 max-w-full gap-1 rounded-md text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center justify-between gap-3 font-medium">
              聊天记录
              <span className="text-xs font-normal text-muted-foreground">
                {row.bundle.length} 条消息 ›
              </span>
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {preview.author}：{preview.text.slice(0, 100)}
            </span>
          </button>
        </DialogTrigger>
        <DialogContent
          aria-describedby={undefined}
          className="grid max-h-[80vh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-2xl"
        >
          <DialogHeader>
            <DialogTitle>聊天记录 · {row.bundle.length} 条消息</DialogTitle>
          </DialogHeader>
          <ol className="min-h-0 divide-y overflow-y-auto overscroll-contain rounded-md border px-4 select-text">
            {row.bundle.map((item, index) => (
              <li key={index} className="grid min-w-0 gap-2 py-4 text-sm break-words">
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span className="truncate font-medium text-foreground">{item.author}</span>
                  <time dateTime={item.time} className="shrink-0">
                    {stamp(item.time, true)}
                  </time>
                </div>
                <div className="w-fit max-w-full rounded-lg bg-muted p-3 leading-6">
                  <RecordContent scope={scope} row={item} />
                </div>
              </li>
            ))}
          </ol>
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <>
      {row.stickerId && window.desktop?.chatTools ? (
        <StickerImage target={scope} id={row.stickerId} />
      ) : chart ? (
        <ChartBody body={chart} className="w-[min(28rem,50vw)]" />
      ) : row.kind === "markdown" ? (
        <ReactMarkdown
          skipHtml
          allowedElements={[
            "p",
            "em",
            "strong",
            "code",
            "pre",
            "blockquote",
            "ul",
            "ol",
            "li",
            "br",
            "h1",
            "h2",
            "h3",
          ]}
          unwrapDisallowed
        >
          {row.text}
        </ReactMarkdown>
      ) : (
        <span className="whitespace-pre-wrap">{row.text}</span>
      )}
      {row.media && <Attachment key={row.media.key} item={row.media} scope={scope} />}
    </>
  )
}
function Bubble({
  scope,
  tools,
  row,
  highlight,
  latest,
  reply,
  quote,
}: {
  scope: ChatTarget
  tools?: Tools
  row: ReadMessage
  highlight: boolean
  latest: boolean
  reply?: () => void
  quote?: ReadMessage
}) {
  const preview = displayReply(row, quote)
  return (
    <li
      data-anchor={highlight || undefined}
      data-latest-confirmed={latest || undefined}
      className={cn("flex flex-col gap-1.5", row.mine ? "items-end" : "items-start")}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{row.author}</span>
        <time>{stamp(row.time, true)}</time>
        {tools && <MessageControls tools={tools} row={row} />}
        {reply && row.kind !== "revoked" && (
          <button className="hover:text-foreground hover:underline" type="button" onClick={reply}>
            回复
          </button>
        )}
      </div>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-6 break-words select-text",
          row.mine ? "rounded-tr-sm bg-primary/10" : "rounded-tl-sm border bg-background",
          row.kind === "revoked" && "text-muted-foreground",
          highlight && "ring-2 ring-primary ring-offset-2 ring-offset-background",
        )}
      >
        {preview && (
          <p className="mb-1 truncate border-l-2 pl-2 text-xs text-muted-foreground">
            {preview.author}：{preview.summary}
          </p>
        )}
        <RecordContent row={row} scope={scope} tools={tools} />
        {tools && row.details?.choice && (
          <Poll vote={row.details.choice} tools={tools} messageId={row.id} />
        )}
      </div>
      {tools && <Reactions tools={tools} row={row} />}
    </li>
  )
}
function Reading({ reader, room }: { reader: ReturnType<typeof useSdkReader>; room: ReadRoom }) {
  const { query, page, error, target, draft } = reader.view!
  const writer = window.desktop?.writer
  const status = reader.view?.status
  const tools: Tools | undefined =
    writer && query.mode === "latest" && page && !error
      ? { writer, target, room, rooms: reader.rooms ?? [], draft, messages: page.messages }
      : undefined
  const composer = useRef<SdkComposerHandle>(null)
  const area = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const initialized = useRef(false)
  const [unseen, setUnseen] = useState(false)
  const last = page?.messages.at(-1)?.seq ?? 0
  useLayoutEffect(() => {
    const el = area.current
    if (!page || !el) return
    if (!initialized.current) {
      initialized.current = true
      if (query.mode === "locate")
        el.querySelector("[data-anchor]")?.scrollIntoView({ block: "center" })
      else el.scrollTop = query.mode === "after" ? 0 : el.scrollHeight
    } else if (query.mode === "latest") {
      if (nearBottom.current) el.scrollTop = el.scrollHeight
      else setUnseen(true)
    }
  }, [page, query.mode])
  const go = (mode: "before" | "after", seq: number) => reader.select(room.id, { mode, seq })
  return (
    <>
      <header className="flex min-h-16 items-center justify-between gap-3 border-b bg-background px-6">
        <div className="min-w-0">
          <h2 className="truncate font-semibold">{room.title}</h2>
          <p className="text-xs text-muted-foreground">
            {kind[room.kind]} · {room.unread} 条未读
          </p>
          {status && (status.typing || status.online != null) && (
            <small className="text-xs text-muted-foreground">
              {status.typing || (status.online ? "在线" : "离线")}
            </small>
          )}
        </div>
        {window.desktop?.chatTools && (
          <HistoryTools
            target={target}
            room={room}
            locate={(messageId) => reader.select(room.id, { mode: "locate", messageId })}
            go={reader.select}
          />
        )}
        {tools && <TopicControl tools={tools} />}
        {(query.mode !== "latest" || unseen) && (
          <Button variant="outline" size="sm" onClick={() => reader.select(room.id)}>
            {room.lastSeq > last && last > 0 ? "有新消息 · " : ""}回到最新
          </Button>
        )}
      </header>
      <div
        ref={area}
        className="min-h-0 flex-1 overflow-y-auto p-5"
        onScroll={(event) => {
          const el = event.currentTarget
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          if (nearBottom.current) setUnseen(false)
        }}
      >
        {error ? (
          <div role="alert" className="space-y-2 text-center text-sm">
            {error}
            <div>
              <Button size="sm" variant="outline" onClick={() => reader.select(room.id, query)}>
                重试
              </Button>
            </div>
          </div>
        ) : !page ? (
          <p role="status" className="text-center text-sm text-muted-foreground">
            正在读取消息…
          </p>
        ) : (
          <>
            {page.before && page.messages.length > 0 && (
              <div className="mb-4 text-center">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => go("before", page.messages[0].seq)}
                >
                  查看更早消息
                </Button>
              </div>
            )}
            {!page.messages.length && !page.outbox?.length && !page.gap && (
              <p className="text-center text-sm text-muted-foreground">暂无消息</p>
            )}
            <ol className="mx-auto max-w-4xl space-y-5" aria-label="聊天记录">
              {page.messages.map((row) => (
                <Bubble
                  key={row.id}
                  scope={target}
                  tools={tools}
                  row={row}
                  latest={row.seq === last}
                  reply={
                    writer &&
                    query.mode === "latest" &&
                    room.canSend &&
                    draft &&
                    !draft.loading &&
                    !draft.review
                      ? () => composer.current?.reply(row.id)
                      : undefined
                  }
                  quote={row.replyTo ? page.messages.find((m) => m.id === row.replyTo) : undefined}
                  highlight={query.mode === "locate" && row.id === query.messageId}
                />
              ))}
              {writer &&
                page.outbox?.map((row) => (
                  <PendingBubble
                    key={row.clientMessageId}
                    row={row}
                    target={target}
                    writer={writer}
                  />
                ))}
            </ol>
            {page.after && last > 0 && (
              <div className="mt-4 text-center">
                <Button size="sm" variant="ghost" onClick={() => go("after", last)}>
                  查看较新消息
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {page?.gap && !page.checkingGap && (
        <div
          role="status"
          className="border-t bg-background px-5 py-2 text-center text-sm text-muted-foreground"
        >
          部分历史尚未同步{" "}
          <Button variant="ghost" size="sm" onClick={() => reader.select(room.id, query)}>
            重新读取
          </Button>
        </div>
      )}
      <footer className="border-t bg-background px-5 py-3 text-center text-xs text-muted-foreground">
        只读预览 · 不发送消息，不更新已读状态
      </footer>
    </>
  )
}
type Rail = Pick<
  ComponentProps<typeof AppRail>,
  | "catalog"
  | "theme"
  | "resolvedTheme"
  | "onThemeChange"
  | "onCatalogChange"
  | "onUserUpdated"
  | "onSignOut"
  | "onRequestQuit"
>
type ShellProps = { bridge: ReadBridge; connection: Connection; children: ReactNode; rail: Rail }
export function SdkReadPage(props: ShellProps) {
  if (!window.desktop?.sdkOffice || !props.connection.user) return <ReadOnlyChat {...props} />
  return <MeetingWorkspace {...props} />
}
function MeetingWorkspace(props: ShellProps) {
  const targetId = props.connection.targetId
  return (
    <DesktopRTC targetId={targetId} userId={props.connection.user!.id}>
      <Workspace key={targetId} {...props} />
    </DesktopRTC>
  )
}
function Workspace(props: ShellProps) {
  const [tab, setTab] = useState<AppSection>("chat")
  const [jump, setJump] = useState<{ conversationId: string; messageId?: string }>()
  const [project, selectProject] = useState<string | null>(null)
  const [contact, selectContact] = useState<ContactLinkTarget>()
  const [unread, setUnread] = useState(false)
  const [documentRequest, setDocumentRequest] = useState<OpenDocumentDetail | null>(null)
  const { connection, rail } = props,
    user = connection.user!
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<OpenDocumentDetail>).detail
      if (!detail || detail.targetId !== connection.targetId) return
      setDocumentRequest(detail)
      setTab("documents")
    }
    window.addEventListener(openDocumentEvent, open)
    return () => window.removeEventListener(openDocumentEvent, open)
  }, [connection.targetId])
  const previous = useRef("")
  const [contacts, setContacts] = useState<DirectorySnapshot>({ pending: true })
  const directory = useRef<ReturnType<typeof observeContactDirectory> | null>(null)
  useEffect(() => {
    const desktop = window.desktop!
    const reader = observeContactDirectory(
      connection.targetId,
      desktop.accountData,
      desktop.sdkOffice!,
      setContacts,
    )
    directory.current = reader
    return () => {
      directory.current = null
      reader.close()
    }
  }, [connection.targetId])
  function refreshContacts() {
    directory.current?.refresh()
  }
  function openContacts(ref?: ContactLinkTarget) {
    selectContact(ref)
    if (tab !== "contacts") refreshContacts()
    setTab("contacts")
  }
  function go(conversationId: string, messageId?: string) {
    setTab("chat")
    setJump({ conversationId, messageId })
  }
  useEffect(
    () =>
      window.desktop?.onOpenMessageNotification((event) => {
        if (event.targetId === connection.targetId) go(event.conversationId, event.messageId)
      }),
    [connection.targetId],
  )
  return (
    <main className="flex h-full min-h-0 overflow-hidden bg-background text-foreground">
      <AppRail
        {...rail}
        targetId={connection.targetId}
        serverUrl={connection.server.url}
        userId={user.id}
        userName={user.nickname || user.name}
        userEmail={user.email}
        isPreview={false}
        activeSection={tab}
        hasUnreadMessages={unread}
        onSectionChange={(next) => {
          if (next === "contacts") return openContacts()
          selectContact(undefined)
          if (next === "chat" && tab === next) {
            document
              .querySelector<HTMLElement>("button[data-unread-conversation]")
              ?.scrollIntoView({ block: "start", behavior: "smooth" })
            return
          }
          if (next === "chat" && tab !== next && previous.current)
            setJump({ conversationId: previous.current })
          setTab(next)
        }}
      />
      <Section
        {...props}
        {...{ go, tab, jump, setUnread, previous, documentRequest, contacts, refreshContacts }}
        contact={contact}
        showContact={openContacts}
        handled={() => setJump(undefined)}
        createdProjectId={project}
        showProject={(id) => {
          selectProject(id)
          setTab("projects")
        }}
      />
    </main>
  )
}
function Section({
  bridge,
  connection,
  rail,
  tab,
  jump,
  go,
  handled,
  previous,
  setUnread,
  createdProjectId,
  showProject,
  contact,
  showContact,
  documentRequest,
  contacts,
  refreshContacts,
}: ShellProps & {
  documentRequest?: OpenDocumentDetail | null
  contacts: DirectorySnapshot
  refreshContacts: () => void
  contact?: ContactLinkTarget
  showContact: (ref: ContactLinkTarget) => void
  tab: AppSection
  jump?: { conversationId: string; messageId?: string }
  go: (id: string, messageId?: string) => void
  handled: () => void
  previous: { current: string }
  setUnread: (unread: boolean) => void
  createdProjectId: string | null
  showProject: (id: string) => void
}) {
  const { targetId } = connection,
    user = connection.user!,
    theme = rail.resolvedTheme
  const api = window.desktop!.sdkOffice!,
    chat = window.desktop!.chatTools!
  const reader = useSdkReader(bridge, targetId, tab === "chat")
  const scope = reader.scope
  useEffect(() => {
    if (!scope) return
    let last = -Infinity
    const restored = () => {
      if (Date.now() - last < 3000) return
      last = Date.now()
      void chat.retryConnection(scope).catch(() => {})
    }
    window.addEventListener("online", restored)
    return () => window.removeEventListener("online", restored)
  }, [chat, scope])
  const [resuming, setResuming] = useState(false)
  async function resumeQueue() {
    if (!reader.scope || resuming) return
    setResuming(true)
    try {
      await unwrap(chat.retryConnection(reader.scope))
      reader.queueResumed()
    } catch {
      showToast({ status: "error", title: "未能恢复队列，请检查连接和本地存储" })
    } finally {
      setResuming(false)
    }
  }
  const { showToast } = useAnimatedToast()
  const viewport = useRef<HTMLDivElement>(null),
    composer = useRef<SdkComposerHandle>(null)
  const [action, showAction] = useState<"group" | "app" | "project">()
  const [dialogDirectory, setDialogDirectory] = useState<DesktopContactDirectory>()
  const directory = dialogDirectory ?? (action === "app" ? undefined : contacts.directory)
  const selected = reader.view?.target.conversationId
  const rooms = reader.rooms ?? []
  const room = rooms.find((r) => r.id === selected)
  const conversations = useMemo(() => reader.rooms?.map(conversationRow) ?? [], [reader.rooms])
  const [clock, setClock] = useState(0)
  const { visible, nextExpiry } = useMemo(
    () => sidebarConversations(conversations, selected, Date.now()),
    [conversations, selected, clock],
  )
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    // 静置时只等最近一个话题到期；休眠恢复后按实际时间重新判断。
    const refresh = () => setClock((value) => value + 1)
    const delay = Math.max(0, Math.min(nextExpiry - Date.now(), 2_147_483_647))
    const timer = window.setTimeout(refresh, delay)
    window.addEventListener("focus", refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("focus", refresh)
    }
  }, [nextExpiry, clock])
  useEffect(() => {
    setUnread(hasUnmutedUnreadConversations(conversations, tab === "chat" ? selected : null))
  }, [conversations, selected, tab, setUnread])
  useEffect(() => {
    if (tab !== "chat" || !jump || !reader.rooms?.some((r) => r.id === jump.conversationId)) return
    const visible =
      jump.messageId &&
      selected === jump.conversationId &&
      reader.view?.query.mode === "latest" &&
      focusVisibleMessage(document.querySelector("[data-chat-history]"), jump.messageId)
    if (!visible) {
      reader.select(
        jump.conversationId,
        jump.messageId ? { mode: "locate", messageId: jump.messageId } : { mode: "latest" },
      )
    }
    handled()
  }, [reader.rooms, reader.select, reader.view?.query.mode, selected, tab, jump, handled])
  useEffect(() => {
    if (!action) {
      setDialogDirectory(undefined)
      return
    }
    let live = true
    // 仅通过已绑定目录取得授权。头像请求只使用受控的实体 ID。
    void unwrap(
      api.directory({
        targetId,
        refresh: action === "app" ? "if-missing" : true,
      }),
    )
      .then((book) => {
        if (live) setDialogDirectory(book)
      })
      .catch(() => {
        if (live) {
          if (action === "app") showAction(undefined)
          showToast({ status: "error", title: "无法加载通讯录" })
        }
      })
    return () => {
      live = false
    }
  }, [action, api, targetId, showToast])
  useEffect(() => {
    if (selected) previous.current = selected
  }, [selected, previous])
  async function found(result: LocalSearchResult) {
    if (result.kind === "message") {
      go(result.conversationId, result.id)
      return
    }
    try {
      const ref = {
        targetId,
        id: result.id,
        type: result.kind === "contact" ? ("user" as const) : result.kind,
      }
      if (result.kind === "group" && !result.joined) {
        showToast({ status: "info", title: "请从通讯录确认加入公开群" })
        return
      }
      const opened = await unwrap(api.open(ref))
      go(opened.id)
    } catch (reason) {
      showToast({
        status: "error",
        title: reason instanceof Error ? reason.message : "未能打开会话",
      })
    }
  }
  const actions = {
    targetId,
    resolvedTheme: theme,
    mentionLabelResolver: () => undefined,
    onCreateGroup: () => showAction("group"),
    onCreateApp: () => showAction("app"),
    onCreateProject: () => showAction("project"),
    onSelectSearchResult: found,
    onSearchResultCloseAutoFocus: () => composer.current?.focus(),
  }
  function avatar(r: ReadRoom | undefined, size = r?.kind === "topic" ? 24 : 40) {
    if (!r?.avatarKey || !reader.scope) return undefined
    return <ConversationAvatar room={r} scope={reader.scope} size={size} theme={theme} />
  }
  return (
    <>
      <h1 className="sr-only">{user.nickname || user.name || user.email}</h1>
      {/* 保留侧栏的滚动位置；隐藏时暂停快捷键和头像监听，列表订阅由外层按账号持有。 */}
      <Activity mode={tab === "chat" ? "visible" : "hidden"}>
        <div className="grid min-w-0 flex-1 grid-cols-[19rem_minmax(0,1fr)]">
          <ConversationSidebar
            {...actions}
            viewportRef={viewport}
            conversations={visible}
            currentUserId={user.id}
            draftPreviews={reader.draftPreviews}
            loading={!reader.rooms}
            selectedId={selected ?? null}
            avatarFor={(id) => avatar(rooms.find((r) => r.id === id))}
            onSelect={(id) => {
              if (id !== selected) reader.select(id)
            }}
            onRefresh={() => {
              refreshContacts()
              reader.retry()
            }}
            onSetPinned={async (conversationId, enabled) => {
              await unwrap(
                chat.manage({ ...reader.scope!, conversationId, action: "pin", enabled }),
              )
            }}
            onSetMuted={async (conversationId, enabled) => {
              await unwrap(
                chat.manage({ ...reader.scope!, conversationId, action: "mute", enabled }),
              )
            }}
            onDismiss={async (conversationId) => {
              await unwrap(chat.manage({ ...reader.scope!, conversationId, action: "dismiss" }))
            }}
          />
          <section className="flex min-h-0 min-w-0 flex-col bg-card" aria-label="聊天区域">
            {reader.queueError && (
              <div role="alert" className="p-2 text-center text-xs text-destructive">
                {reader.queueError.message}部分消息可能已送达，请勿重复发送。
                <button
                  className="ml-2 underline"
                  disabled={resuming}
                  onClick={() => void resumeQueue()}
                >
                  {resuming ? "正在恢复…" : "恢复待发队列"}
                </button>
              </div>
            )}
            {((reader.link && reader.link !== "ready") || reader.error) && (
              <button
                className="p-2 text-xs text-muted-foreground"
                onClick={() => {
                  if (reader.scope) void chat.retryConnection(reader.scope)
                  reader.retry()
                }}
              >
                {reader.error || "连接中断，点击重连"}
              </button>
            )}
            {room && reader.view ? (
              <OpenProject.Provider value={showProject}>
                <SdkConversation
                  key={reader.view.query.requestId}
                  {...{ reader, room, connection, theme, conversations, composer }}
                  avatar={avatar(room, 36)}
                />
              </OpenProject.Provider>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xgui-background-2">
                <span className="flex size-32 items-center justify-center rounded-full bg-xgui-background-1">
                  <HugeiconsIcon icon={FlashIcon} className="size-16" aria-hidden />
                </span>
              </div>
            )}
          </section>
        </div>
      </Activity>
      {tab === "chat" ? null : tab === "contacts" ? (
        <ContactsPage
          {...actions}
          requestedSelection={contact}
          userId={user.id}
          organizationName={connection.info.organizationName || "通讯录"}
          serverUrl={connection.server.url}
          onOpenConversation={go}
          onRefresh={refreshContacts}
          snapshot={contacts}
        />
      ) : tab === "documents" ? (
        <DocumentsPage targetId={targetId} request={documentRequest} />
      ) : tab === "meetings" ? (
        <MeetingsHome key={`meetings:${targetId}`} />
      ) : tab === "projects" ? (
        <ProjectsPage {...actions} createdProjectId={createdProjectId} />
      ) : (
        <SectionPlaceholder section={tab} />
      )}
      {action === "group" && (
        <CreateGroupConversationDialog
          targetId={targetId}
          currentUserId={user.id}
          theme={theme}
          contacts={directory?.users ?? []}
          apps={directory?.apps ?? []}
          loading={!directory}
          onClose={() => showAction(undefined)}
          onCreated={(c) => {
            showAction(undefined)
            go(c.id)
          }}
        />
      )}
      {action === "app" && directory && (
        <ClientAppDialog
          mode="create"
          targetId={targetId}
          serverUrl={connection.server.url}
          currentUserId={user.id}
          theme={theme}
          users={directory.users}
          credentials={null}
          onClose={() => {
            showAction(undefined)
            refreshContacts()
          }}
          onChanged={() => undefined}
          onAvatarChanged={() => undefined}
        />
      )}
      {action === "project" && (
        <ProjectCreateDialog
          targetId={targetId}
          theme={theme}
          loading={!directory}
          groups={
            directory?.groups
              .filter((g) => g.joined)
              .map((g) => ({
                id: g.id,
                type: "group",
                name: g.name,
                avatarType: "group",
                avatarId: g.id,
                memberCount: g.memberCount,
                createdAt: "",
                lastMessageAt: null,
                lastMessageSummary: "",
                pinned: false,
                notificationMuted: false,
                isBuiltinAssistant: false,
                unreadCount: 0,
              })) ?? []
          }
          onClose={() => showAction(undefined)}
          onCreated={(p) => {
            showAction(undefined)
            showProject(p.id)
          }}
        />
      )}
      <NamecardDialogHost
        targetId={targetId}
        theme={theme}
        conversations={conversations}
        onOpenContact={showContact}
      />
    </>
  )
}
function ReadOnlyChat({ bridge, connection, children, rail }: ShellProps) {
  const reader = useSdkReader(bridge, connection.targetId)
  const rooms = reader.rooms ?? []
  const keyword = reader.term.trim().toLocaleLowerCase()
  const filtered = keyword
    ? rooms.filter((r) => r.title.toLocaleLowerCase().includes(keyword))
    : rooms
  const byId = new Map(rooms.map((r) => [r.id, r]))
  const room = byId.get(reader.view?.query.conversationId ?? "")
  const offline = reader.link && reader.link !== "ready"
  return (
    <main className="grid h-full min-h-0 grid-cols-[19rem_minmax(0,1fr)] bg-background">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="space-y-3 border-b p-4">
          <div className="flex items-center justify-between gap-2">
            <h1 className="truncate font-semibold">
              {connection.user?.nickname || connection.user?.name || connection.user?.email}
            </h1>
            <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
              {window.desktop?.writer ? "收发候选版" : "只读候选版"}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-lg bg-muted px-3">
            <HugeiconsIcon
              icon={Search01Icon}
              className="size-4 text-muted-foreground"
              aria-hidden
            />
            <input
              className="h-9 w-full min-w-0 bg-transparent text-sm outline-none"
              type="search"
              placeholder="搜索会话和本地消息"
              aria-label="搜索会话和本地消息"
              maxLength={120}
              value={reader.term}
              onChange={(event) => reader.search(event.target.value)}
            />
          </div>
          {offline && (
            <p role="status" className="text-xs text-muted-foreground">
              连接中断，正在重连，可查看本地记录
            </p>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
            <span>
              {keyword ? "匹配的会话" : "会话"} · {filtered.length}
            </span>
            {window.desktop?.sdkMedia && reader.scope && <CacheButton scope={reader.scope} />}
            {window.desktop?.chatTools && reader.scope && (
              <SessionTools scope={reader.scope} reload={reader.retry} />
            )}
            <Button size="icon-sm" variant="ghost" aria-label="重新加载会话" onClick={reader.retry}>
              <HugeiconsIcon icon={RefreshIcon} className="size-4" aria-hidden />
            </Button>
          </div>
          {reader.error ? (
            <p className="p-3 text-sm text-destructive" role="alert">
              {reader.error}
            </p>
          ) : !reader.rooms ? (
            <p className="p-3 text-sm text-muted-foreground">正在同步会话…</p>
          ) : !rooms.length ? (
            <p className="p-3 text-sm text-muted-foreground">暂无可见会话</p>
          ) : null}
          {filtered.map((r) => (
            <RoomRow
              scope={reader.scope}
              theme={rail.resolvedTheme}
              key={r.id}
              room={r}
              selected={r.id === room?.id}
              onClick={() => reader.select(r.id)}
            />
          ))}
          {keyword && (
            <section className="mt-3 border-t pt-3" aria-label="本地聊天记录">
              <h2 className="px-2 text-xs text-muted-foreground">本地聊天记录</h2>
              {reader.searching ? (
                <p className="p-3 text-sm">正在搜索…</p>
              ) : reader.searchError ? (
                <p role="alert" className="p-3 text-sm">
                  {reader.searchError}
                </p>
              ) : !reader.results.hits.length ? (
                <p className="p-3 text-sm text-muted-foreground">没有匹配的消息</p>
              ) : (
                reader.results.hits.map(
                  (hit) =>
                    byId.has(hit.conversationId) && (
                      <button
                        type="button"
                        key={hit.id}
                        className="mt-1 block w-full rounded-lg p-2 text-left hover:bg-muted"
                        onClick={() =>
                          reader.select(hit.conversationId, { mode: "locate", messageId: hit.id })
                        }
                      >
                        <span className="block truncate text-sm font-medium">
                          {byId.get(hit.conversationId)?.title}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {hit.snippet}
                        </span>
                      </button>
                    ),
                )
              )}
              <div className="flex justify-between">
                {reader.hasPrevious && (
                  <Button size="sm" variant="ghost" onClick={reader.previous}>
                    上一页
                  </Button>
                )}
                {reader.results.nextCursor && (
                  <Button size="sm" variant="ghost" onClick={reader.next}>
                    下一页
                  </Button>
                )}
              </div>
            </section>
          )}
        </div>
        <div className="grid gap-2 border-t p-3">
          <p className="truncate text-xs text-muted-foreground">
            {connection.server.name} · {connection.info.organizationName}
          </p>
          {children}
        </div>
      </aside>
      <section className="flex min-h-0 flex-col bg-muted/35">
        {room && reader.view ? (
          <Reading key={reader.view.query.requestId} reader={reader} room={room} />
        ) : (
          <div className="m-auto px-6 text-center">
            <h2 className="font-medium">选择一个会话</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              浏览已同步消息，或搜索本地记录定位原文
            </p>
          </div>
        )}
      </section>
    </main>
  )
}
