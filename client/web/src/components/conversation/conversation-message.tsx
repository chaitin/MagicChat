import * as React from "react"
import {
  AlertCircle,
  Bot,
  LoaderCircle,
  UploadCircle,
} from "@/components/icons"
import { getAvatarInitial } from "@/lib/avatar"
import { cn } from "@/lib/utils"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  MessageActionMenu,
  MessageMoreActionsMenu,
} from "@/components/message-action-menu"
import { MessageReactionAddButton } from "@/components/conversation/message-reactions"
import { useMessageHighlight } from "@/features/chat/history/use-message-highlight"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import { MessageAvatar } from "@/features/chat/messages/message-avatar"
import { MessageBodyRenderer } from "@/features/chat/messages/message-body"
import { useMessageMenu } from "@/features/chat/messages/use-message-menu"
import { BubbleContent } from "@/features/chat/messages/bubble-content"
import {
  areMessageBubblePropsEqual,
  messageBodyUsesMentionLabels,
  type MessageBubbleProps,
} from "@/features/chat/messages/message-equality"

export const SystemMessageBadge = React.memo(function SystemMessageBadge({
  highlightRequestKey,
  currentUserId,
  mentionLabelResolver,
  message,
}: {
  currentUserId: string
  mentionLabelResolver: MentionLabelResolver
  message: ConversationPanelMessage
  highlightRequestKey?: number
}) {
  const badgeRef = React.useRef<HTMLSpanElement | null>(null)
  useMessageHighlight(badgeRef, highlightRequestKey)
  return (
    <div
      className="flex justify-center"
      data-conversation-message-id={message.id}
    >
      <Badge
        className={cn(
          "h-auto max-w-[min(80%,36rem)] rounded-xl text-center leading-relaxed whitespace-normal",
          highlightRequestKey !== undefined && "ring-2 ring-xgui-orange"
        )}
        ref={badgeRef}
        variant="secondary"
      >
        <MessageBodyRenderer
          body={message.body}
          currentUserId={currentUserId}
          mentionLabelResolver={mentionLabelResolver}
        />
      </Badge>
    </div>
  )
}, areSystemMessageBadgePropsEqual)

function areSystemMessageBadgePropsEqual(
  previous: {
    currentUserId: string
    mentionLabelResolver: MentionLabelResolver
    message: ConversationPanelMessage
    highlightRequestKey?: number
  },
  next: {
    currentUserId: string
    mentionLabelResolver: MentionLabelResolver
    message: ConversationPanelMessage
    highlightRequestKey?: number
  }
) {
  return (
    previous.currentUserId === next.currentUserId &&
    previous.highlightRequestKey === next.highlightRequestKey &&
    previous.message.body === next.message.body &&
    (previous.mentionLabelResolver === next.mentionLabelResolver ||
      !messageBodyUsesMentionLabels(next.message.body))
  )
}

export const MessageBubble = React.memo(function MessageBubble(
  props: MessageBubbleProps
) {
  const {
    highlightRequestKey,
    message,
    conversation,
    onInsertMention,
    onSetReaction,
    onToggleSelected,
    selectable = true,
    canReply = true,
    selected = false,
    selectionMode = false,
  } = props
  const fromMe = message.role === "me"
  const fallback = message.senderAppId ? (
    <Bot className="size-4" />
  ) : fromMe ? (
    "我"
  ) : (
    getAvatarInitial(conversation.name)
  )
  const canInsertAuthorMention =
    canReply &&
    (conversation.type === "group" ||
      conversation.topic?.parentConversationType === "group") &&
    message.mentionTarget !== null
  const unavailable =
    message.role === "system" ||
    message.body.type === "system_event" ||
    message.body.type === "revoked" ||
    message.body.type === "unsupported"
  const showReactionButton =
    canReply &&
    message.body.type !== "sticker" &&
    message.body.type !== "choice" &&
    message.body.type !== "forward_bundle"
  const bubbleRef = React.useRef<HTMLDivElement | null>(null)
  useMessageHighlight(bubbleRef, highlightRequestKey)
  const {
    messageActionOptions,
    handleMessageContextMenu,
    handleMoreActionsOpenChange,
  } = useMessageMenu(props, bubbleRef)
  function handleAuthorMentionClick() {
    if (!message.mentionTarget) {
      return
    }

    onInsertMention(message.mentionTarget)
  }

  function handleSelectionClick(event: React.MouseEvent<HTMLDivElement>) {
    if (!selectionMode || !selectable || !onToggleSelected) {
      return
    }
    if (
      event.target instanceof Element &&
      event.target.closest("[data-slot=checkbox]")
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onToggleSelected(message)
  }

  const flushImageBubble =
    (message.body.type === "image" || message.body.type === "video") &&
    !message.replyTo &&
    !message.topic
  const messageBody = (
    <div
      className={cn(
        "group/message-bubble min-w-0 rounded-md text-sm leading-relaxed shadow-sm",
        highlightRequestKey !== undefined && "ring-2 ring-xgui-orange",
        message.topic
          ? "max-w-[calc(30rem+1.5rem)]"
          : message.body.type === "text"
            ? "max-w-120"
            : "max-w-full",
        message.body.type === "sticker"
          ? "p-0 shadow-none"
          : flushImageBubble
            ? "overflow-hidden p-0"
            : "p-3",
        message.body.type !== "sticker" &&
          (fromMe
            ? "bg-(--weui-brand-1) text-foreground hover:bg-(--weui-brand-1) data-[state=open]:bg-(--weui-brand-1)"
            : "bg-zinc-100 text-foreground dark:bg-zinc-800"),
        message.body.type !== "sticker" &&
          !selectionMode &&
          !fromMe &&
          "hover:bg-zinc-200/60 data-[state=open]:bg-zinc-200 hover:dark:bg-zinc-700/60 dark:data-[state=open]:bg-zinc-700"
      )}
      data-message-action-trigger={
        !selectionMode && !unavailable ? "" : undefined
      }
      onContextMenu={
        !selectionMode && !unavailable ? handleMessageContextMenu : undefined
      }
      ref={bubbleRef}
    >
      <BubbleContent {...props} flushImageBubble={flushImageBubble} />
    </div>
  )
  const renderedMessageBody =
    selectionMode || unavailable ? (
      messageBody
    ) : (
      <MessageActionMenu {...messageActionOptions}>
        {messageBody}
      </MessageActionMenu>
    )

  return (
    <div
      className={cn(
        "group/message-row relative rounded-md transition-colors",
        selectionMode && "px-3 py-2 pl-11",
        selected && "bg-primary/5"
      )}
      data-conversation-message-id={message.id}
      data-message-selection-row
      onClickCapture={handleSelectionClick}
    >
      {selectionMode && (
        <Checkbox
          aria-label={`${selected ? "取消选择" : "选择"}${message.author}的消息`}
          checked={selected}
          className="absolute top-4 left-3"
          disabled={!selectable}
          onCheckedChange={() => onToggleSelected?.(message)}
        />
      )}
      <div
        className={cn("flex gap-3", fromMe ? "justify-end" : "justify-start")}
      >
        {!fromMe && <MessageAvatar fallback={fallback} message={message} />}
        <div
          className={cn(
            "flex max-w-[min(70%,64rem)] min-w-0 flex-col gap-1",
            fromMe ? "items-end" : "items-start"
          )}
        >
          <div className="flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {canInsertAuthorMention && !selectionMode ? (
              <button
                className="max-w-32 cursor-pointer truncate p-0 text-muted-foreground transition-colors hover:text-(--weui-link)"
                onClick={handleAuthorMentionClick}
                onMouseDown={(event) => event.preventDefault()}
                title={message.author}
                type="button"
              >
                {message.author}
              </button>
            ) : (
              <span className="max-w-32 truncate" title={message.author}>
                {message.author}
              </span>
            )}
            <span className="shrink-0">{message.time}</span>
          </div>
          <div
            className={cn(
              "flex max-w-full items-end gap-1.5",
              fromMe && "flex-row-reverse"
            )}
            data-slot="message-bubble-line"
          >
            {renderedMessageBody}
            {message.deliveryStatus === "sending" && (
              <LoaderCircle
                aria-label="消息发送中"
                className="size-4 animate-spin text-muted-foreground"
              />
            )}
            {message.deliveryStatus === "failed" && (
              <Button
                aria-label="重试发送消息"
                className="group/retry size-6 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={message.retry}
                size="icon"
                title="发送失败，点击重试"
                variant="ghost"
              >
                <AlertCircle className="size-4 group-hover/retry:hidden group-focus-visible/retry:hidden [&>circle]:fill-current [&>path]:stroke-white" />
                <UploadCircle className="hidden size-4 group-hover/retry:block group-focus-visible/retry:block" />
              </Button>
            )}
            {!selectionMode && !unavailable && (
              <div
                className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/message-row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100"
                data-slot="message-hover-actions"
              >
                {onSetReaction && showReactionButton && (
                  <MessageReactionAddButton
                    align={fromMe ? "end" : "start"}
                    onSetReaction={(text, reacted) =>
                      onSetReaction(message, text, reacted)
                    }
                  />
                )}
                <MessageMoreActionsMenu
                  {...messageActionOptions}
                  align={fromMe ? "end" : "start"}
                  onOpenChange={handleMoreActionsOpenChange}
                />
              </div>
            )}
          </div>
          {message.delegatedByName && (
            <div className="text-xs text-muted-foreground">
              由 {message.delegatedByName} 代发
            </div>
          )}
        </div>
        {fromMe && (
          <MessageAvatar
            fallback="我"
            fallbackClassName="bg-primary text-primary-foreground"
            message={message}
          />
        )}
      </div>
    </div>
  )
}, areMessageBubblePropsEqual)
