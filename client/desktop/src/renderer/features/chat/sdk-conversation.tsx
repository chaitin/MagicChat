import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import type {
  DesktopConversation,
  DesktopMessage,
  ForwardMessagesResult,
} from "../../../shared/account-data"
import type { ReadRoom } from "../../../shared/sdk-chat"
import { participantKey, participantName } from "../../../shared/participant-name"
import type { MentionTarget } from "../../../shared/message-mentions"
import type { OutgoingRow } from "../../../shared/sdk-compose"
import type { Connection } from "../../../shared/auth"
import type { ForwardReceipt } from "../../../shared/sdk-actions"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { ContactProfileProvider } from "@/components/avatar/contact-profile-popover"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { ChatHeader } from "./components/chat-header"
import { MessageList, MessagePresentation } from "./components/message-list"
import { SdkBubbleTarget } from "./message-bodies/context"
import { RoomAvatar } from "./sdk-attachment"
import { MessageSelectionToolbar } from "./components/message-selection-toolbar"
import { ForwardMessageDialog } from "./components/forward-message-dialog"
import { SdkComposer, type SdkComposerHandle } from "./sdk-composer"
import { TopicControl } from "./sdk-message-tools"
import { displayMessage, displayPending, mergeOutgoing } from "./sdk-display-model"
import { searchText, type MentionCandidate } from "./conversation-mentions"
import type { useSdkReader } from "./use-sdk-reader"
import { useChatViewport } from "./use-chat-viewport"
import { unwrap } from "../contacts/sdk-directory"

type MessageOperation =
  | { kind: "deleteFailed"; row: OutgoingRow }
  | { kind: "revoke" | "topic"; id: string }
  | { kind: "forward"; ids: string[]; mode: "merged" | "separate" }
type Props = {
  reader: ReturnType<typeof useSdkReader>
  room: ReadRoom
  connection: Connection
  theme: "light" | "dark"
  conversations: DesktopConversation[]
  composer: RefObject<SdkComposerHandle | null>
  avatar: ReactNode
}
export function SdkConversation({
  reader,
  room,
  connection,
  theme,
  conversations,
  composer,
  avatar,
}: Props) {
  const { target, query, page, error, draft, memberRevision, status, quote } = reader.view!
  const { targetId } = target,
    me = connection.user!,
    userName = me.nickname || me.name
  const writer = window.desktop!.writer!,
    api = window.desktop!.chatTools!,
    office = window.desktop!.sdkOffice!
  const latest = query.mode === "latest"
  const area = useRef<HTMLDivElement>(null)
  const [members, setMembers] = useState<MentionCandidate[]>([])
  const [selection, setSelection] = useState<Set<string>>()
  const [op, setOp] = useState<MessageOperation>()
  const [retry, setRetry] = useState<ForwardReceipt>()
  const [blocked, block] = useState(false)
  const [editable, setEditable] = useState(new Set<string>())
  const [pending, setPending] = useState(false)
  const [reactions, setReactions] = useState(new Set<string>())
  const { showToast } = useAnimatedToast()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const focus = useCallback(() => composer.current?.focus(), [composer])
  const canCompose = !!(room.canSend && draft && page && !error)
  const canReply = !!(
    room.canSend &&
    draft &&
    !draft.loading &&
    !draft.review &&
    !draft.submitting &&
    page &&
    !error &&
    !selection
  )
  const group =
    room.kind === "group" ||
    reader.rooms?.some((r) => r.id === room.parentId && r.kind === "group") === true
  const assistantTitle = reader.rooms?.find((r) => r.builtin)?.title
  const canLoadMembers = canCompose && !draft?.loading
  useEffect(() => {
    let live = true
    setMembers([])
    if (!canLoadMembers) return
    void unwrap(writer.members(target))
      .then((rows) => {
        if (live)
          setMembers(
            rows.map(({ avatarKey, ...m }) => ({
              ...m,
              renderImage: avatarKey
                ? (fallback: ReactNode) => (
                    <RoomAvatar
                      key={avatarKey}
                      scope={target}
                      asset={avatarKey}
                      fallback={fallback}
                    />
                  )
                : undefined,
              description:
                m.targetType === "all" ? "所有成员" : m.targetType === "app" ? "应用" : "成员",
              searchText: searchText(
                m.targetType === "all" ? [m.label, "全体", "all", "everyone"] : [m.label],
              ),
            })),
          )
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [writer, target, canLoadMembers, memberRevision, assistantTitle])
  const labels = useMemo(() => {
    const map = new Map<string, string>()
    function add(type: MentionTarget["type"], id: string, value: string) {
      const key = participantKey(type, id)
      const name = participantName(id, value)
      if (name && !map.has(key)) map.set(key, name)
    }
    add("user", me.id, userName)
    for (const m of members) add(m.targetType, m.id, m.label)
    for (const row of page?.messages ?? []) {
      if (row.kind === "revoked") continue
      if (row.senderId && row.senderType && row.senderType !== "system")
        add(row.senderType, row.senderId, row.author)
      for (const { first } of row.details?.reactions ?? [])
        if (first) add(first.type ?? "user", first.id, first.name)
    }
    return ({ type, id }: MentionTarget) => map.get(participantKey(type, id))
  }, [members, me.id, userName, page])
  const byId = useMemo(() => new Map(page?.messages.map((r) => [r.id, r])), [page])
  const outgoing = useMemo(() => new Map(page?.outbox?.map((r) => [r.clientMessageId, r])), [page])
  const messages = useMemo(() => {
    const result = mergeOutgoing(page?.messages ?? [], page?.outbox ?? []).map((row) =>
      "status" in row
        ? displayPending(row, room.id, me.id)
        : displayMessage(row, room.id, me.id, byId.get(row.replyTo ?? "")),
    )
    if (page?.source)
      result.unshift({
        ...displayMessage(page.source, room.id, me.id),
        virtualType: "topic_source",
        id: "source:" + page.source.id,
        seq: 0,
      })
    return result
  }, [page, me.id, room.id, byId])
  const last = page?.messages.at(-1)
  const firstWaiting = page?.outbox?.find((row) => row.status !== "failed")
  // 已读跟随选中的会话，不跟随焦点或滚动位置。翻页、回执和草稿变化不重复上报。
  useEffect(() => {
    if (!room.canRead || room.lastSeq <= 0) return
    void writer.read({ ...target, seq: room.lastSeq }).catch(() => {})
  }, [writer, target, room.canRead, room.lastSeq])
  const viewport = useChatViewport(area, query, page, target, reader.move, problem)
  useEffect(() => {
    if (canCompose && !draft?.loading && !draft?.review) focus()
  }, [canCompose, draft?.loading, focus])
  useEffect(() => {
    if (!selection && !op) return
    function cancel(e: KeyboardEvent) {
      if (e.key === "Escape" && !op) setSelection(undefined)
    }
    window.addEventListener("keydown", cancel)
    return () => window.removeEventListener("keydown", cancel)
  }, [selection, op])
  const selected = new Map(
    messages
      .filter((m) => selection?.has(m.id) && byId.get(m.id)?.details?.canForward)
      .map((m) => [m.id, m.seq]),
  )
  const current = conversations.find((c) => c.id === room.id)!
  function problem(reason: unknown) {
    if (active.current)
      showToast({ status: "error", title: reason instanceof Error ? reason.message : "操作未完成" })
  }
  function open(next?: MessageOperation) {
    setOp(next)
    setRetry(undefined)
    block(false)
  }
  function toggle({ id }: DesktopMessage) {
    if (!byId.get(id)?.details?.canForward) return
    if (selection && selection.size >= 50 && !selection.has(id)) {
      showToast({ status: "warning", title: "一次最多选择 50 条消息" })
      return
    }
    setSelection((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else if (next.size < 50) next.add(id)
      return next
    })
  }
  async function forward(ids: string[]): Promise<ForwardMessagesResult> {
    if (op?.kind !== "forward" || blocked) throw Error("请先核对转发记录")
    if (
      retry &&
      (retry.failed.length !== ids.length || !ids.every((id) => retry.failed.includes(id)))
    )
      throw Error("请仅重试原失败目标")
    try {
      const reply = await unwrap(
        writer.forward(
          retry?.retryId
            ? { ...target, retryId: retry.retryId }
            : {
                ...target,
                plan: { mode: op.mode, messageIds: op.ids, targetConversationIds: ids },
              },
        ),
      )
      if (reply.failed.length) setRetry(reply)
      return {
        sentCount: ids.length - reply.failed.length,
        failedCount: reply.failed.length,
        results: ids.map((conversationId) => ({
          conversationId,
          messages: [],
          status: reply.failed.includes(conversationId) ? "failed" : "sent",
        })),
      }
    } catch (e) {
      block(true)
      throw e
    }
  }
  async function confirm() {
    if (!op || op.kind === "forward" || pending) return
    setPending(true)
    try {
      if (op.kind === "deleteFailed") {
        await unwrap(
          writer.deleteFailed({
            ...target,
            localId: op.row.localId,
            clientMessageId: op.row.clientMessageId,
          }),
        )
      } else if (op.kind === "revoke") {
        const reply = await unwrap(writer.revoke({ ...target, messageId: op.id }))
        if (reply.editable) setEditable((old) => new Set(old).add(op.id))
      } else {
        const reply = await unwrap(writer.topic({ ...target, action: "create", messageId: op.id }))
        if (active.current)
          showToast({
            status: "success",
            title: reply.syncPending ? "话题已创建，正在同步" : "话题已创建",
          })
      }
    } catch (e) {
      problem(e)
    } finally {
      setPending(false)
      open()
    }
  }
  async function react(message: DesktopMessage, text: string, reacted: boolean) {
    const key = message.id + "\0" + text
    if (!byId.get(message.id)?.details?.canReact || reactions.has(key)) return
    setReactions((old) => new Set(old).add(key))
    try {
      await unwrap(writer.react({ ...target, messageId: message.id, text, reacted }))
    } catch (e) {
      problem(e)
    } finally {
      setReactions((old) => {
        const next = new Set(old)
        next.delete(key)
        return next
      })
    }
  }
  function resend(row?: OutgoingRow) {
    if (row?.status === "failed")
      void unwrap(
        writer.retry({ ...target, localId: row.localId, clientMessageId: row.clientMessageId }),
      ).catch(problem)
  }
  async function reply(id: string) {
    if (!canReply || !draft) return
    if (latest) return composer.current?.reply(id)
    try {
      await unwrap(writer.quote({ ...target, messageId: id, snapshotId: draft.snapshotId }))
      if (active.current) focus()
    } catch (error) {
      problem(error)
    }
  }
  function locate(messageId: string) {
    const node = Array.from(
      area.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [],
    ).find((n) => n.dataset.messageId === messageId)
    if (node) {
      node.scrollIntoView({ block: "center" })
      node.animate([{ backgroundColor: "var(--muted)" }, { backgroundColor: "transparent" }], {
        duration: 900,
      })
    } else reader.select(room.id, { mode: "locate", messageId })
  }
  function accepted() {
    // 只响应当前页面主动提交的成功回执，收信、编辑、取消或未确认的提交都不改变阅读位置。
    if (active.current) viewport.onScrollToBottom()
  }
  const manage = async (conversationId: string, action: "pin" | "mute", enabled: boolean) => {
    await unwrap(api.manage({ ...target, conversationId, action, enabled }))
  }
  const dismiss = async (conversationId: string) => {
    await unwrap(api.manage({ ...target, conversationId, action: "dismiss" }))
  }
  const tools = {
    writer,
    target,
    room,
    draft,
    rooms: reader.rooms ?? [],
    messages: page?.messages ?? [],
  }
  return (
    <ContactProfileProvider
      targetId={targetId}
      currentUserId={me.id}
      currentUserEmail={me.email}
      currentUserName={userName}
      theme={theme}
      onFocusConversation={focus}
      onOpenConversation={async (type, id) => {
        const result = await unwrap(office.open({ targetId, type, id }))
        if (active.current) reader.select(result.id)
      }}
    >
      <ChatHeader
        conversation={{
          ...current,
          memberCount: current.memberCount || (group ? members.length : 0),
        }}
        targetId={targetId}
        resolvedTheme={theme}
        currentUserId={me.id}
        status={status?.typing}
        avatarImage={avatar}
        onlineContactKeys={
          status?.online == null
            ? null
            : new Set(status.online ? [current.avatarType + ":" + current.avatarId] : [])
        }
        onSetPinned={(id, v) => manage(id, "pin", v)}
        onSetMuted={(id, v) => manage(id, "mute", v)}
        onDismiss={dismiss}
        onConversationRemoved={reader.retry}
        onLocateMessage={async (id) => {
          locate(id)
          return true
        }}
        historyTarget={target}
        extraActions={room.kind === "topic" && latest && <TopicControl tools={tools} />}
      />
      {error ? (
        <div role="alert" className="m-auto text-sm">
          {error}
          <Button variant="ghost" onClick={() => reader.select(room.id)}>
            回到最新消息
          </Button>
        </div>
      ) : (
        <>
          <MessagePresentation.Provider
            value={{
              latest: last?.id,
              senderImage: (message) => {
                const asset =
                  message.virtualType === "topic_source"
                    ? page?.source?.senderAvatarKey
                    : byId.get(message.id)?.senderAvatarKey
                if (!asset) return
                return (fallback) => (
                  <RoomAvatar key={asset} scope={target} asset={asset} fallback={fallback} />
                )
              },
              reeditable: editable,
              status: (m) => outgoing.get(m.clientMessageId)?.status,
              deliveryNote: (m) => {
                const row = outgoing.get(m.clientMessageId)
                if (!row) return null
                if (row.status === "failed")
                  return (
                    <div className="flex max-w-full flex-wrap justify-end gap-x-2 text-xs text-destructive">
                      <span>{row.reason || "发送失败"}</span>
                      <button
                        className="underline"
                        disabled={pending || !!selection}
                        onClick={() => open({ kind: "deleteFailed", row })}
                      >
                        删除失败消息
                      </button>
                    </div>
                  )
                const note =
                  row.status === "retrying"
                    ? "正在自动重试"
                    : firstWaiting?.status === "retrying"
                      ? "排队中，等待前一条重试"
                      : row !== firstWaiting
                        ? "排队中"
                        : ""
                return note && <span className="text-xs text-muted-foreground">{note}</span>
              },
              allow: (m) => {
                const info = byId.get(m.id)?.details
                return {
                  reply: !!info && canReply,
                  forward: !!info?.canForward,
                  topic: !m.topic && !!info?.canStartTopic,
                  revoke: !!info?.canRevoke,
                  react: !!info?.canReact,
                  vote: !!info && room.canRead && room.canSend,
                }
              },
            }}
          >
            <SdkBubbleTarget.Provider value={target}>
              <MessageList
                messages={messages}
                loading={!page}
                {...viewport}
                historyRef={area}
                targetId={targetId}
                userId={me.id}
                userName={userName}
                resolvedTheme={theme}
                conversationName={room.title}
                showChoiceResponseCounts={group}
                topicCreationEnabled={room.kind !== "topic"}
                revokeEnabled={latest}
                canModerateMessages={!!room.canModerate}
                mentionLabelResolver={labels}
                mentionCandidates={selection ? [] : members}
                onMentionSender={(m) => composer.current?.mention(m)}
                pendingReactionKeys={reactions}
                revokingMessageIds={new Set()}
                highlightedMessageId={query.mode === "locate" ? query.messageId : null}
                newMessageCount={0}
                messageGap={null}
                loadingGap={false}
                onReachGap={reader.retry}
                onReachTop={() => {
                  if (!selection) viewport.onReachTop()
                }}
                onReachBottom={() => {
                  if (!selection) viewport.onReachBottom()
                }}
                onSetReaction={react}
                onSubmitChoice={async (m, optionIds) => {
                  if (
                    !room.canRead ||
                    !room.canSend ||
                    !byId.has(m.id) ||
                    m.virtualType ||
                    m.deliveryStatus ||
                    m.seq <= 0
                  )
                    throw Error("当前消息不可提交选择")
                  await unwrap(writer.vote({ ...target, messageId: m.id, optionIds }))
                }}
                onOpenTopic={(id) => {
                  if (
                    reader.rooms?.some(
                      (r) => r.id === id && r.kind === "topic" && r.parentId === room.id,
                    )
                  ) {
                    reader.select(id)
                    return
                  }
                  void unwrap(api.selectTopic({ ...target, id }))
                    .then((topicId) => {
                      if (active.current) reader.select(topicId)
                    })
                    .catch(problem)
                }}
                onCreateTopic={(m) => open({ kind: "topic", id: m.id })}
                onReeditRevokedMessage={(m) => {
                  if (!draft || draft.review || draft.submitting) return
                  void unwrap(
                    writer.reedit({ ...target, messageId: m.id, snapshotId: draft.snapshotId }),
                  )
                    .then(() => {
                      setEditable((old) => {
                        const next = new Set(old)
                        next.delete(m.id)
                        return next
                      })
                      if (active.current) focus()
                    })
                    .catch(problem)
                }}
                onReplyMessage={(m) => void reply(m.id)}
                onLocateReplyMessage={(m) => {
                  if (m.replyTo) locate(m.replyTo.id)
                }}
                onReplyCloseFocus={focus}
                selectionActive={!!selection}
                selectedMessageIds={selected}
                onForwardMessage={(m) => open({ kind: "forward", ids: [m.id], mode: "separate" })}
                onStartMessageSelection={(m) => setSelection(new Set([m.id]))}
                onToggleMessageSelection={toggle}
                onRevokeMessage={async (m) => open({ kind: "revoke", id: m.id })}
                onRetryMessage={(m) => resend(outgoing.get(m.clientMessageId))}
              />
            </SdkBubbleTarget.Provider>
          </MessagePresentation.Provider>
          {page?.gap && !page.checkingGap && (
            <button
              type="button"
              className="p-2 text-xs text-muted-foreground"
              onClick={() => reader.select(room.id)}
            >
              部分历史尚未同步，点击重试
            </button>
          )}
          {selection && (
            <MessageSelectionToolbar
              count={selected.size}
              onCancel={() => setSelection(undefined)}
              onForward={(mode) => open({ kind: "forward", ids: [...selected.keys()], mode })}
            />
          )}
          {canCompose && draft && page && (
            <div hidden={!!selection}>
              <SdkComposer
                theme={theme}
                ref={composer}
                room={room}
                writer={writer}
                target={target}
                draft={draft}
                messages={page.messages}
                historyQuote={quote}
                onAccepted={accepted}
                candidates={members}
                assistantName={group ? assistantTitle : members[0]?.label}
              />
            </div>
          )}
          {!room.canSend && (
            <footer className="border-t p-3 text-center text-xs text-muted-foreground">
              当前会话不可发送消息
            </footer>
          )}
        </>
      )}
      {op?.kind === "forward" && (
        <ForwardMessageDialog
          conversations={conversations}
          targetId={targetId}
          theme={theme}
          messageCount={op.ids.length}
          onForward={forward}
          retryOnly={!!retry}
          blocked={blocked || op.ids.some((id) => !byId.get(id)?.details?.canForward)}
          onComplete={() => setSelection(undefined)}
          onClose={() => open()}
        />
      )}
      {op && op.kind !== "forward" && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !pending) open()
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {op.kind === "deleteFailed"
                  ? "删除失败消息"
                  : op.kind === "topic"
                    ? "创建话题"
                    : "撤回消息"}
              </DialogTitle>
              <DialogDescription>
                {op.kind === "deleteFailed"
                  ? "只从本机删除这条失败记录及其暂存附件，无法恢复。不会撤回已送达的消息。"
                  : op.kind === "topic"
                    ? "以这条消息为起点创建独立话题？"
                    : "确认撤回这条消息？其他成员将无法再查看原文。"}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={() => open()}>
                取消
              </Button>
              <Button disabled={pending} onClick={() => void confirm()}>
                {op.kind === "deleteFailed"
                  ? "仅从本机删除"
                  : op.kind === "topic"
                    ? "确认创建话题"
                    : "确认撤回"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </ContactProfileProvider>
  )
}
