import {
  Fragment,
  createContext,
  useContext,
  forwardRef,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type MouseEvent,
  type RefObject,
} from "react"
import {
  AlertCircleIcon,
  ArrowDown02Icon,
  Loading03Icon,
  MoreHorizontalIcon,
  UploadCircle01Icon,
} from "@hugeicons/core-free-icons"
import type { DesktopMessage } from "../../../../shared/account-data"
import type { MessageGap } from "../../../../shared/message-window"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { ContactProfilePopover } from "@/components/avatar/contact-profile-popover"
import { HugeiconsIcon, type HugeiconsIconProps } from "@/components/icons/hugeicons-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import { formatMentionText, type MentionLabelResolver } from "@/lib/message-mentions"
import { cn } from "@/lib/utils"
import {
  canCreateDesktopMessageTopic,
  canForwardDesktopMessage,
  canRevokeDesktopMessage,
  getDesktopMessageEditableBody,
  getDesktopMessageReplyAuthor,
} from "../message-actions"
import type { MentionCandidate } from "../conversation-mentions"
import { MessageBodyRenderer } from "../message-body-renderer"
import { MessageActionsDropdown, MessageCopyMenu } from "../message-copy-menu"
import { MessageReactionChips } from "../message-reaction-chips"
import { MessageReactionPicker } from "../message-reaction-picker"
import { TopicReplyPreview } from "../topic-reply-preview"

// 只替换数据来源和需短期授权的正文。气泡、菜单、选区及历史交互由两种数据源共用。
export const MessagePresentation = createContext<{
  latest?: string
  senderImage: (message: DesktopMessage) => ((fallback: ReactNode) => ReactNode) | undefined
  allow: (message: DesktopMessage) => {
    reply: boolean
    forward: boolean
    topic: boolean
    revoke: boolean
    react: boolean
    vote?: boolean
  }
  reeditable: ReadonlySet<string>
  status: (message: DesktopMessage) => string | undefined
  deliveryNote?: (message: DesktopMessage) => ReactNode
} | null>(null)

export const MessageList = memo(function MessageList({
  messages,
  loading,
  loadingBefore,
  beforeMessagesError,
  historyRef,
  targetId,
  userId,
  userName,
  resolvedTheme,
  conversationName,
  showChoiceResponseCounts,
  topicCreationEnabled,
  revokeEnabled,
  canModerateMessages,
  mentionLabelResolver,
  mentionCandidates,
  onMentionSender,
  pendingReactionKeys,
  revokingMessageIds,
  highlightedMessageId,
  newMessageCount,
  hasMoreAfterMessages,
  showBackToLatest = false,
  messageGap,
  loadingGap,
  onReachGap,
  onViewportScroll,
  onScrollToBottom,
  onReachTop,
  onReachBottom,
  onSetReaction,
  onSubmitChoice,
  onOpenTopic,
  onCreateTopic,
  onReeditRevokedMessage,
  onReplyMessage,
  onLocateReplyMessage,
  onReplyCloseFocus,
  onForwardMessage,
  onStartMessageSelection,
  onToggleMessageSelection,
  selectionActive,
  selectedMessageIds,
  onRevokeMessage,
  onRetryMessage,
}: {
  messages: DesktopMessage[]
  loading: boolean
  loadingBefore: boolean
  beforeMessagesError: boolean
  historyRef: RefObject<HTMLDivElement | null>
  targetId: string
  userId: string
  userName: string
  resolvedTheme: "light" | "dark"
  conversationName: string
  showChoiceResponseCounts: boolean
  topicCreationEnabled: boolean
  revokeEnabled: boolean
  canModerateMessages: boolean
  mentionLabelResolver: MentionLabelResolver
  mentionCandidates: MentionCandidate[]
  onMentionSender: (candidate: MentionCandidate) => void
  pendingReactionKeys: Set<string>
  revokingMessageIds: Set<string>
  highlightedMessageId: string | null
  newMessageCount: number
  hasMoreAfterMessages: boolean
  showBackToLatest?: boolean
  messageGap: MessageGap | null
  loadingGap: boolean
  onReachGap: () => void
  onViewportScroll: (viewport: HTMLDivElement) => void
  onScrollToBottom: () => void
  onReachTop: () => void
  onReachBottom: () => void
  onSetReaction: (message: DesktopMessage, text: string, reacted: boolean) => Promise<void>
  onSubmitChoice: (message: DesktopMessage, optionIds: string[]) => Promise<void>
  onOpenTopic: (conversationId: string) => void
  onCreateTopic: (message: DesktopMessage) => void
  onReeditRevokedMessage: (message: DesktopMessage) => void
  onReplyMessage: (message: DesktopMessage) => void
  onLocateReplyMessage: (message: DesktopMessage) => void
  onReplyCloseFocus: () => void
  onForwardMessage: (message: DesktopMessage) => void
  onStartMessageSelection: (message: DesktopMessage) => void
  onToggleMessageSelection: (message: DesktopMessage) => void
  selectionActive: boolean
  selectedMessageIds: ReadonlyMap<string, number>
  onRevokeMessage: (message: DesktopMessage) => Promise<void>
  onRetryMessage: (message: DesktopMessage) => void
}) {
  const gapRef = useRef<HTMLDivElement>(null)
  const gapAutoArmedRef = useRef(true)
  const expandedMessageIdsRef = useRef({ conversationId: "", ids: new Set<string>() })
  useLayoutEffect(
    () => () => {
      const viewport = historyRef.current
      if (viewport) onViewportScroll(viewport)
    },
    [historyRef, onViewportScroll],
  )
  useEffect(() => {
    if (loading || loadingBefore || beforeMessagesError || messages.length === 0) return
    const frame = window.requestAnimationFrame(() => {
      const viewport = historyRef.current
      if (viewport && viewport.scrollTop <= 80) onReachTop()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [loading, loadingBefore, beforeMessagesError, messages, historyRef, onReachTop])

  // 插入本地失败行后，真实的历史缺口仍由相邻的已确认序号决定。
  const gapStarts = useMemo(() => {
    let previous = 0
    const starts = new Set<string>()
    for (const message of messages) {
      if (message.seq <= 0) continue
      if (previous > 0 && message.seq > previous + 1) starts.add(message.id)
      previous = message.seq
    }
    return starts
  }, [messages])
  const conversationId = messages[0]?.conversationId
  if (conversationId && expandedMessageIdsRef.current.conversationId !== conversationId) {
    expandedMessageIdsRef.current = { conversationId, ids: new Set() }
  }
  const senderMentions = useMemo(
    () =>
      new Map(
        mentionCandidates
          .filter((candidate) => candidate.targetType !== "all")
          .map((candidate) => [`${candidate.targetType}:${candidate.id.toLowerCase()}`, candidate]),
      ),
    [mentionCandidates],
  )
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <ScrollArea
        data-chat-history
        type="hover"
        scrollHideDelay={200}
        viewportRef={historyRef}
        onViewportScroll={(event) => {
          onViewportScroll(event.currentTarget)
          const gap = gapRef.current?.getBoundingClientRect()
          const viewport = event.currentTarget.getBoundingClientRect()
          if (!gap || gap.bottom < viewport.top - 80 || gap.top > viewport.bottom + 80) {
            gapAutoArmedRef.current = true
          } else if (
            messageGap &&
            !messageGap.unavailable &&
            !loadingGap &&
            gapAutoArmedRef.current
          ) {
            gapAutoArmedRef.current = false
            onReachGap()
          }
          if (!beforeMessagesError && event.currentTarget.scrollTop <= 80) onReachTop()
          // 即使没有下一页，手动滚到底时也要通知会话恢复最新消息订阅。
          if (
            event.currentTarget.scrollHeight -
              event.currentTarget.scrollTop -
              event.currentTarget.clientHeight <=
            80
          )
            onReachBottom()
        }}
        className="min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
        viewportClassName="overflow-x-hidden [&>div]:block! [&>div]:w-full! [&>div]:min-w-0!"
      >
        <div className="min-h-full px-4 py-6">
          {loading ? (
            <div className="absolute inset-0 grid place-items-center text-muted-foreground">
              <HugeiconsIcon
                icon={Loading03Icon}
                className="size-5 animate-spin"
                aria-label="正在读取聊天记录"
              />
            </div>
          ) : messages.length === 0 ? (
            <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
              暂无聊天记录
            </div>
          ) : (
            <>
              {beforeMessagesError && !loadingBefore && (
                <div className="flex justify-center pb-4">
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={onReachTop}
                  >
                    加载更早消息未完成，点击重试
                  </button>
                </div>
              )}
              {loadingBefore && (
                <div
                  role="status"
                  className="-mt-6 flex h-6 items-center justify-center gap-1.5 text-center text-xs text-muted-foreground"
                >
                  <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" aria-hidden />
                  正在加载历史消息
                </div>
              )}
              <div role="list" aria-label="聊天记录" className="flex w-full flex-col gap-5">
                {messages.map((message, index) => (
                  <Fragment key={message.id}>
                    {gapStarts.has(message.id) && message.seq !== messageGap?.beforeSeq && (
                      <div className="text-center text-xs text-muted-foreground">
                        中间消息未保存在本地
                      </div>
                    )}
                    {messageGap && message.seq === messageGap.beforeSeq && (
                      <div
                        ref={gapRef}
                        className="flex justify-center py-2 text-xs text-muted-foreground"
                      >
                        {messageGap.unavailable ? (
                          <span>中间消息未保存在本地</span>
                        ) : (
                          <button
                            type="button"
                            disabled={loadingGap}
                            onClick={onReachGap}
                            className="rounded-full border border-border px-3 py-1 hover:text-foreground disabled:opacity-60"
                          >
                            {loadingGap ? "正在加载中间消息" : "中间还有消息，点击加载"}
                          </button>
                        )}
                      </div>
                    )}
                    {shouldShowMessageTimeMarker(messages[index - 1], message) && (
                      <div className="text-center text-xs text-muted-foreground">
                        {formatMessageTime(message.createdAt)}
                      </div>
                    )}
                    <MessageRow
                      message={message}
                      initialExpanded={expandedMessageIdsRef.current.ids.has(message.id)}
                      onExpand={() => expandedMessageIdsRef.current.ids.add(message.id)}
                      targetId={targetId}
                      userId={userId}
                      userName={userName}
                      resolvedTheme={resolvedTheme}
                      conversationName={conversationName}
                      showChoiceResponseCounts={showChoiceResponseCounts}
                      topicCreationEnabled={topicCreationEnabled}
                      revokeEnabled={revokeEnabled}
                      canModerateMessages={canModerateMessages}
                      mentionLabelResolver={mentionLabelResolver}
                      senderMention={
                        !selectionActive && !message.virtualType && message.senderId
                          ? senderMentions.get(
                              `${message.senderType}:${message.senderId.toLowerCase()}`,
                            )
                          : undefined
                      }
                      onMentionSender={onMentionSender}
                      pendingReactionKeys={pendingReactionKeys}
                      revokingMessageIds={revokingMessageIds}
                      highlighted={message.id === highlightedMessageId}
                      onSetReaction={onSetReaction}
                      onSubmitChoice={onSubmitChoice}
                      onOpenTopic={onOpenTopic}
                      onCreateTopic={onCreateTopic}
                      onReeditRevokedMessage={onReeditRevokedMessage}
                      onReplyMessage={onReplyMessage}
                      onLocateReplyMessage={onLocateReplyMessage}
                      onReplyCloseFocus={onReplyCloseFocus}
                      onForwardMessage={onForwardMessage}
                      onStartMessageSelection={onStartMessageSelection}
                      onToggleMessageSelection={onToggleMessageSelection}
                      selectionActive={selectionActive}
                      selectedMessageIds={selectedMessageIds}
                      onRevokeMessage={onRevokeMessage}
                      onRetryMessage={onRetryMessage}
                    />
                  </Fragment>
                ))}
              </div>
            </>
          )}
        </div>
      </ScrollArea>
      {(showBackToLatest || newMessageCount > 0 || hasMoreAfterMessages) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-popover/50 px-4 shadow-lg hover:bg-popover hover:text-xgui-brand dark:bg-popover/50 dark:hover:bg-popover"
          onClick={onScrollToBottom}
        >
          <HugeiconsIcon icon={ArrowDown02Icon} className="size-4" aria-hidden />
          {showBackToLatest || hasMoreAfterMessages
            ? "回到最新消息"
            : `${newMessageCount} 条新消息`}
        </Button>
      )}
    </div>
  )
})

function MessageRow({
  message,
  initialExpanded,
  onExpand,
  targetId,
  userId,
  userName,
  resolvedTheme,
  conversationName,
  showChoiceResponseCounts,
  topicCreationEnabled,
  revokeEnabled,
  canModerateMessages,
  mentionLabelResolver,
  senderMention,
  onMentionSender,
  pendingReactionKeys,
  revokingMessageIds,
  highlighted,
  onSetReaction,
  onSubmitChoice,
  onOpenTopic,
  onCreateTopic,
  onReeditRevokedMessage,
  onReplyMessage,
  onLocateReplyMessage,
  onReplyCloseFocus,
  onForwardMessage,
  onStartMessageSelection,
  onToggleMessageSelection,
  selectionActive,
  selectedMessageIds,
  onRevokeMessage,
  onRetryMessage,
}: {
  message: DesktopMessage
  initialExpanded: boolean
  onExpand: () => void
  targetId: string
  userId: string
  userName: string
  resolvedTheme: "light" | "dark"
  conversationName: string
  showChoiceResponseCounts: boolean
  topicCreationEnabled: boolean
  revokeEnabled: boolean
  canModerateMessages: boolean
  mentionLabelResolver: MentionLabelResolver
  senderMention: MentionCandidate | undefined
  onMentionSender: (candidate: MentionCandidate) => void
  pendingReactionKeys: Set<string>
  revokingMessageIds: Set<string>
  highlighted: boolean
  onSetReaction: (message: DesktopMessage, text: string, reacted: boolean) => Promise<void>
  onSubmitChoice: (message: DesktopMessage, optionIds: string[]) => Promise<void>
  onOpenTopic: (conversationId: string) => void
  onCreateTopic: (message: DesktopMessage) => void
  onReeditRevokedMessage: (message: DesktopMessage) => void
  onReplyMessage: (message: DesktopMessage) => void
  onLocateReplyMessage: (message: DesktopMessage) => void
  onReplyCloseFocus: () => void
  onForwardMessage: (message: DesktopMessage) => void
  onStartMessageSelection: (message: DesktopMessage) => void
  onToggleMessageSelection: (message: DesktopMessage) => void
  selectionActive: boolean
  selectedMessageIds: ReadonlyMap<string, number>
  onRevokeMessage: (message: DesktopMessage) => Promise<void>
  onRetryMessage: (message: DesktopMessage) => void
}) {
  const menuTriggerRef = useRef<HTMLDivElement>(null)
  const presentation = useContext(MessagePresentation)
  const rights = presentation?.allow(message)
  const attrs = presentation
    ? {
        "data-latest-confirmed": presentation.latest === message.id || undefined,
        "data-anchor": highlighted || undefined,
        "data-delivery": presentation.status(message),
      }
    : {}

  if (message.body.type === "system_event") {
    return (
      <article {...attrs} data-message-id={message.id} className="flex justify-center">
        <Badge
          variant="secondary"
          className={cn(highlighted && "ring-2 ring-xgui-orange message-highlight-flash")}
        >
          <MessageBodyRenderer
            body={message.body}
            targetId={targetId}
            currentUserId={userId}
            mentionLabelResolver={mentionLabelResolver}
            conversationName={conversationName}
          />
        </Badge>
      </article>
    )
  }

  const flushMediaBubble = shouldFlushMediaBubble(message)
  const flushInteractiveCardBubble = shouldFlushInteractiveCardBubble(message)
  const flushBubble = flushMediaBubble || flushInteractiveCardBubble
  const sticker = message.body.type === "sticker"
  const canFavoriteSticker = sticker && !message.deliveryStatus && !message.virtualType
  const canDiscuss = !sticker && message.body.type !== "forward_bundle"
  const senderDisplayName = messageSenderName(
    message,
    mentionLabelResolver,
    userName,
    conversationName,
  )
  function locateReplyMessage(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (selectionActive || !message.replyTo) return
    onLocateReplyMessage(message)
  }

  const replyAction =
    rights?.reply !== false &&
    !message.deliveryStatus &&
    !message.virtualType &&
    message.body.type !== "revoked" &&
    message.body.type !== "unsupported"
      ? () => onReplyMessage(message)
      : undefined
  const forwardable = rights?.forward ?? canForwardDesktopMessage(message)
  const forwardAction = forwardable ? () => onForwardMessage(message) : undefined
  const selectAction =
    forwardable && !selectionActive ? () => onStartMessageSelection(message) : undefined
  const createTopicAction =
    canDiscuss &&
    (rights?.topic ?? canCreateDesktopMessageTopic(message, topicCreationEnabled, false))
      ? () => onCreateTopic(message)
      : undefined
  const revokeAction =
    (rights?.revoke ??
    canRevokeDesktopMessage(
      message,
      revokeEnabled,
      canModerateMessages,
      revokingMessageIds.has(message.id),
    ))
      ? () => onRevokeMessage(message)
      : undefined
  return (
    <article
      {...attrs}
      data-message-id={message.id}
      data-virtual={message.virtualType}
      className={cn(
        "group/message-row relative flex items-start gap-2",
        selectionActive && "py-2 pr-3 pl-10",
        selectionActive && selectedMessageIds.has(message.id) && "rounded-md bg-xgui-background-1",
        message.isMine ? "justify-end" : "justify-start",
      )}
    >
      {selectionActive && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          disabled={!forwardable}
          className="absolute inset-0 z-10 cursor-pointer disabled:cursor-not-allowed"
          onClick={() => onToggleMessageSelection(message)}
        />
      )}
      {selectionActive && (
        <Checkbox
          className="absolute top-9 left-3 z-20"
          checked={selectedMessageIds.has(message.id)}
          disabled={!forwardable}
          onCheckedChange={forwardable ? () => onToggleMessageSelection(message) : undefined}
          aria-label={`选择${senderDisplayName}的消息`}
        />
      )}
      {!message.isMine &&
        message.senderId &&
        (message.senderType === "user" || message.senderType === "app") && (
          <ContactProfilePopover
            type={message.senderType}
            id={message.senderId}
            fallbackName={senderDisplayName}
          >
            <EntityAvatar
              targetId={targetId}
              type={message.senderType}
              id={message.senderId}
              renderImage={presentation?.senderImage(message)}
              theme={resolvedTheme}
              size={32}
              label={`${senderDisplayName}头像`}
            />
          </ContactProfilePopover>
        )}
      <div
        className={cn(
          "flex max-w-[75%] min-w-0 flex-col gap-1",
          message.isMine ? "items-end" : "items-start",
        )}
      >
        <div className="flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {message.virtualType === "topic_source" && <Badge variant="secondary">话题来源</Badge>}
          {senderMention ? (
            <button
              type="button"
              className="max-w-32 cursor-pointer truncate text-left hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              title={`@${senderDisplayName}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onMentionSender({ ...senderMention, label: senderDisplayName })}
            >
              {senderDisplayName}
            </button>
          ) : (
            <span className="max-w-32 truncate">{senderDisplayName}</span>
          )}
          <span className="shrink-0">{formatMessageTime(message.createdAt)}</span>
        </div>
        <div
          className={cn("flex max-w-full items-end gap-1.5", message.isMine && "flex-row-reverse")}
        >
          <MessageCopyMenu
            body={message.body}
            canFavoriteSticker={canFavoriteSticker}
            summary={message.content}
            targetId={targetId}
            menuTriggerRef={menuTriggerRef}
            onReply={replyAction}
            onReplyCloseFocus={onReplyCloseFocus}
            onForward={forwardAction}
            onMultiSelect={selectAction}
            onCreateTopic={createTopicAction}
            onRevoke={revokeAction}
            className={cn(
              "group/bubble max-w-full text-sm leading-6",
              highlighted && "ring-2 ring-xgui-orange message-highlight-flash",
              !sticker && "rounded-xl",
              !sticker && (flushBubble ? "overflow-hidden p-0" : "px-3 py-2.5"),
              !sticker &&
                (message.isMine
                  ? "rounded-tr-sm bg-xgui-brand-1 hover:bg-xgui-brand-6 data-menu-open:bg-xgui-brand-6"
                  : "rounded-tl-sm bg-muted hover:bg-xgui-background-6 data-menu-open:bg-xgui-background-6"),
            )}
          >
            {message.replyTo && (
              <button
                type="button"
                disabled={selectionActive}
                aria-label="定位被引用的原消息"
                title="点击定位原消息"
                onClick={locateReplyMessage}
                className="mb-2 block w-full min-w-0 cursor-pointer border-l-2 border-foreground/20 pl-2 text-left text-xs hover:border-xgui-brand hover:bg-foreground/5 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none"
              >
                <span className="block truncate font-medium text-foreground/80">
                  {getDesktopMessageReplyAuthor(message.replyTo, mentionLabelResolver)}
                </span>
                <span className="line-clamp-2 text-muted-foreground">
                  {formatMentionText(message.replyTo.summary, mentionLabelResolver)}
                </span>
              </button>
            )}
            <MessageBodyRenderer
              body={message.body}
              targetId={targetId}
              currentUserId={userId}
              mentionLabelResolver={mentionLabelResolver}
              conversationName={conversationName}
              messageId={message.id}
              initialExpanded={initialExpanded}
              onExpand={onExpand}
              choice={message.choice}
              uiChoice={message.uiChoice}
              uiAssets={message.uiAssets}
              showChoiceResponseCounts={showChoiceResponseCounts && !!message.choice}
              onReeditRevoked={
                getDesktopMessageEditableBody(message) || presentation?.reeditable.has(message.id)
                  ? () => onReeditRevokedMessage(message)
                  : undefined
              }
              onChoiceRespond={
                message.virtualType ||
                message.deliveryStatus ||
                message.seq <= 0 ||
                selectionActive ||
                rights?.vote === false ||
                (!message.choice && !message.uiChoice)
                  ? undefined
                  : (optionIds) => onSubmitChoice(message, optionIds)
              }
              flushMedia={flushMediaBubble}
              flushInteractiveCard={flushInteractiveCardBubble}
            />
            {message.virtualType !== "topic_source" && message.reactions.length > 0 && (
              <div className={cn("max-w-full min-w-0", flushBubble && "mx-2 mb-2")}>
                <MessageReactionChips
                  targetId={targetId}
                  theme={resolvedTheme}
                  conversationId={message.conversationId}
                  messageId={message.id}
                  reactions={message.reactions}
                  expandBubble={message.body.type === "text" || message.body.type === "markdown"}
                  pendingKeys={pendingReactionKeys}
                  resolveLabel={mentionLabelResolver}
                  onSetReaction={(text, reacted) => onSetReaction(message, text, reacted)}
                />
              </div>
            )}
            {message.topic && (
              <TopicReplyPreview
                topic={message.topic}
                targetId={targetId}
                currentUserId={userId}
                currentUserName={userName}
                resolvedTheme={resolvedTheme}
                mentionLabelResolver={mentionLabelResolver}
                onOpen={() => onOpenTopic(message.topic!.conversationId)}
              />
            )}
          </MessageCopyMenu>
          <MessageStatus
            message={message}
            canReact={canDiscuss && (rights?.react ?? true)}
            readOnly={
              !!rights &&
              !rights.reply &&
              !rights.forward &&
              !rights.topic &&
              !rights.revoke &&
              !rights.react
            }
            onRetry={() => onRetryMessage(message)}
            onSetReaction={(text) => onSetReaction(message, text, true)}
            moreMenu={
              <MessageActionsDropdown
                body={message.body}
                canFavoriteSticker={canFavoriteSticker}
                summary={message.content}
                targetId={targetId}
                selectionContainerRef={menuTriggerRef}
                onReply={replyAction}
                onReplyCloseFocus={onReplyCloseFocus}
                onForward={forwardAction}
                onMultiSelect={selectAction}
                onCreateTopic={createTopicAction}
                onRevoke={revokeAction}
              >
                <MessageHoverActionButton label="更多操作" icon={MoreHorizontalIcon} />
              </MessageActionsDropdown>
            }
          />
        </div>
        {message.deliveryStatus && presentation?.deliveryNote?.(message)}
      </div>
      {message.isMine && (
        <ContactProfilePopover type="user" id={userId} fallbackName={userName}>
          <EntityAvatar
            targetId={targetId}
            type="user"
            id={userId}
            theme={resolvedTheme}
            size={32}
            label={`${userName}头像`}
          />
        </ContactProfilePopover>
      )}
    </article>
  )
}

function MessageStatus({
  canReact = true,
  readOnly = false,
  message,
  onRetry,
  onSetReaction,
  moreMenu,
}: {
  canReact?: boolean
  readOnly?: boolean
  message: DesktopMessage
  onRetry: () => void
  onSetReaction: (text: string) => Promise<void>
  moreMenu: ReactNode
}) {
  if (message.deliveryStatus === "sending") {
    return (
      <span className="mb-2 flex size-7 shrink-0 items-center justify-center text-muted-foreground">
        <HugeiconsIcon
          icon={Loading03Icon}
          className="size-5 animate-spin"
          aria-label="消息发送中"
        />
      </span>
    )
  }
  if (message.deliveryStatus === "failed") {
    return (
      <button
        type="button"
        className="group/status mb-2 flex size-7 shrink-0 items-center justify-center rounded-full text-destructive transition-colors hover:bg-destructive/10"
        aria-label="重试发送消息"
        title="发送失败，点击重试"
        onClick={onRetry}
      >
        <HugeiconsIcon
          icon={AlertCircleIcon}
          className="size-5 group-hover/status:hidden"
          aria-hidden
        />
        <HugeiconsIcon
          icon={UploadCircle01Icon}
          className="hidden size-5 group-hover/status:block"
          aria-hidden
        />
      </button>
    )
  }
  if (
    readOnly ||
    message.deliveryStatus ||
    message.virtualType === "topic_source" ||
    message.body.type === "revoked" ||
    message.body.type === "unsupported"
  ) {
    return null
  }
  return (
    <div className="mb-2 flex h-7 shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/message-row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
      {canReact && (
        <MessageReactionPicker align={message.isMine ? "end" : "start"} onSelect={onSetReaction} />
      )}
      {moreMenu}
    </div>
  )
}

const MessageHoverActionButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & {
    label: string
    icon: HugeiconsIconProps["icon"]
  }
>(function MessageHoverActionButton({ label, icon, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs outline-none transition-colors hover:text-xgui-brand focus-visible:ring-[3px] focus-visible:ring-ring/50"
      aria-label={label}
      title={label}
      {...props}
    >
      <HugeiconsIcon icon={icon} className="size-3.5" aria-hidden />
    </button>
  )
})

function formatMessageTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
  }
  return `${twoDigits(date.getMonth() + 1)}/${twoDigits(date.getDate())}`
}

// 发送者名字按通讯录现查，消息里存的 sender_name 只作兜底。
function messageSenderName(
  message: DesktopMessage,
  mentionLabelResolver: MentionLabelResolver,
  userName: string,
  conversationName: string,
) {
  if (message.senderType === "system") return "系统"
  if (message.isMine) return message.senderName.trim() || userName
  const label =
    message.senderId && (message.senderType === "user" || message.senderType === "app")
      ? mentionLabelResolver({ id: message.senderId, type: message.senderType })
      : undefined
  return label || message.senderName.trim() || conversationName
}

function shouldFlushMediaBubble(message: DesktopMessage) {
  return (
    (message.body.type === "image" || message.body.type === "video") &&
    !message.replyTo &&
    !message.topic
  )
}

function shouldFlushInteractiveCardBubble(message: DesktopMessage) {
  return (
    (message.body.type === "link" || message.body.type === "forward_bundle") &&
    !message.replyTo &&
    !message.topic
  )
}

function shouldShowMessageTimeMarker(
  previous: DesktopMessage | undefined,
  message: DesktopMessage,
) {
  if (!previous) return false
  const previousTime = new Date(previous.createdAt).getTime()
  const currentTime = new Date(message.createdAt).getTime()
  return (
    Number.isFinite(previousTime) &&
    Number.isFinite(currentTime) &&
    currentTime - previousTime > 60 * 60 * 1_000
  )
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}
