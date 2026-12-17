import * as React from "react"
import { ArrowDown, LoaderCircle, MessageCircle } from "lucide-react"
import { type ClientConversation } from "@/lib/client-data-api"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Button } from "@/components/ui/button"
import {
  MessageBubble,
  SystemMessageBadge,
} from "@/components/conversation/conversation-message"
import { ConversationStatusIndicator } from "@/components/conversation/conversation-status-indicator"
import { formatConversationMessageTime } from "@/lib/conversation-message-presenter"
import {
  useHistoryScroll,
  type ConversationHistoryNavigation,
} from "@/features/chat/history/use-history-scroll"
export type { ConversationHistoryNavigation }
import type {
  ConversationPanelMentionTarget,
  ConversationPanelMessage,
  ConversationPanelMessageSelection,
} from "@/lib/conversation-panel-types"

export const ConversationPanelHistory = React.memo(
  function ConversationPanelHistory({
    canReply = true,
    conversation,
    currentUserId,
    error,
    loading,
    loadingBefore,
    header,
    mentionLabelResolver,
    messages,
    status,
    messageSelection,
    onCompactMessages = noop,
    onRegisterMessageView = noopRegistration,
    onForwardMessage,
    onCreateTopic,
    onLoadBeforeMessages,
    onStartMessageSelection,
    onInsertMention,
    onOpenTopic,
    onReeditRevokedMessage,
    onReplyToMessage,
    onRevokeMessage,
    onSetMessageReaction,
    onRespondToChoice,
    onToggleMessageSelection,
    navigation,
  }: {
    canReply?: boolean
    conversation: ClientConversation
    currentUserId: string
    error: string | null
    loading: boolean
    loadingBefore: boolean
    header?: React.ReactNode
    mentionLabelResolver: MentionLabelResolver
    messages: ConversationPanelMessage[]
    status?: string
    messageSelection?: ConversationPanelMessageSelection
    onCompactMessages?: () => void
    onRegisterMessageView?: (conversationId: string) => () => void
    onForwardMessage?: (message: ConversationPanelMessage) => void
    onCreateTopic?: (message: ConversationPanelMessage) => void
    onLoadBeforeMessages: () => void
    onStartMessageSelection?: (message: ConversationPanelMessage) => void
    onInsertMention: (target: ConversationPanelMentionTarget) => void
    onOpenTopic?: (conversationId: string) => void
    onReeditRevokedMessage?: (message: ConversationPanelMessage) => void
    onReplyToMessage: (message: ConversationPanelMessage) => void
    onRevokeMessage?: (message: ConversationPanelMessage) => void
    onSetMessageReaction?: (
      message: ConversationPanelMessage,
      text: string,
      reacted: boolean
    ) => Promise<void>
    onRespondToChoice?: (
      message: ConversationPanelMessage,
      optionIds: string[]
    ) => Promise<void>
    onToggleMessageSelection?: (message: ConversationPanelMessage) => void
    navigation?: ConversationHistoryNavigation
  }) {
    const {
      viewportRef,
      setHistoryContentRef,
      handleViewportScroll,
      handleJumpToLatest,
      highlightedMessage,
      pendingNewMessageCount,
    } = useHistoryScroll({
      conversationId: conversation.id,
      loadingBefore,
      messages,
      selectionActive: messageSelection?.active,
      onCompactMessages,
      onRegisterMessageView,
      onLoadBeforeMessages,
      navigation,
    })
    function handleHistoryContextMenu(event: React.MouseEvent<HTMLDivElement>) {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-message-action-trigger]")
      ) {
        return
      }

      event.preventDefault()
    }

    if (loading && !header) {
      return (
        <div
          className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-muted/10 text-sm text-muted-foreground"
          data-testid="conversation-history-loading"
        >
          <LoaderCircle className="size-4 animate-spin" />
          <span>正在加载消息</span>
        </div>
      )
    }

    if (error && messages.length === 0 && !header) {
      return (
        <div
          className="flex min-h-0 flex-1 items-center justify-center bg-muted/10 px-6 text-center text-sm text-muted-foreground"
          data-testid="conversation-history-error"
        >
          {error}
        </div>
      )
    }

    if (messages.length === 0 && header) {
      return (
        <div className="relative min-h-0 flex-1">
          <ScrollArea
            className="size-full bg-muted/10"
            data-testid="conversation-panel-history"
            viewportProps={{
              className: "[&>div]:block! [&>div]:w-full! [&>div]:min-w-0!",
              onContextMenu: handleHistoryContextMenu,
            }}
            viewportRef={viewportRef}
          >
            <div
              ref={setHistoryContentRef}
              className="flex w-full flex-col gap-5 px-5 py-6"
              data-testid="conversation-history-content"
            >
              {header}
              {loading && (
                <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  <span>正在加载话题回复</span>
                </div>
              )}
              {error && (
                <div className="text-center text-xs text-muted-foreground">
                  {error}
                </div>
              )}
            </div>
          </ScrollArea>
        </div>
      )
    }

    if (messages.length === 0) {
      return (
        <div className="flex min-h-0 flex-1 flex-col bg-muted/10">
          <Empty
            className="h-full min-h-0 flex-1 rounded-none"
            data-testid="conversation-history-empty"
          >
            <EmptyMedia>
              <MessageCircle className="size-14 text-muted-foreground/25" />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>暂无消息</EmptyTitle>
              <EmptyDescription>发送第一条消息开始对话</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      )
    }

    return (
      <div className="relative min-h-0 flex-1">
        <ScrollArea
          className="size-full bg-muted/10"
          data-testid="conversation-panel-history"
          viewportProps={{
            className: "[&>div]:block! [&>div]:w-full! [&>div]:min-w-0!",
            onContextMenu: handleHistoryContextMenu,
            onScroll: handleViewportScroll,
          }}
          viewportRef={viewportRef}
        >
          <div
            ref={setHistoryContentRef}
            className="flex w-full flex-col gap-5 px-5 py-6"
            data-testid="conversation-history-content"
          >
            {header}
            {loadingBefore && (
              <div
                className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
                data-testid="conversation-history-loading-before"
              >
                <LoaderCircle className="size-3.5 animate-spin" />
                <span>正在加载更早消息</span>
              </div>
            )}
            {messages.map((message, index) => (
              <React.Fragment key={message.id}>
                {shouldShowMessageTimeMarker(messages[index - 1], message) && (
                  <div
                    className="text-center text-xs text-muted-foreground"
                    data-message-time-marker
                  >
                    {formatConversationMessageTime(message.createdAt)}
                  </div>
                )}
                <div>
                  {message.role === "system" ? (
                    <SystemMessageBadge
                      highlightRequestKey={
                        highlightedMessage?.messageId === message.id
                          ? highlightedMessage.requestKey
                          : undefined
                      }
                      currentUserId={currentUserId}
                      mentionLabelResolver={mentionLabelResolver}
                      message={message}
                    />
                  ) : (
                    <MessageBubble
                      highlightRequestKey={
                        highlightedMessage?.messageId === message.id
                          ? highlightedMessage.requestKey
                          : undefined
                      }
                      canReply={
                        canReply && message.virtualType !== "topic_source"
                      }
                      message={message}
                      conversation={conversation}
                      currentUserId={currentUserId}
                      mentionLabelResolver={mentionLabelResolver}
                      onForward={
                        message.virtualType !== "topic_source" &&
                        isMessageForwardable(message)
                          ? onForwardMessage
                          : undefined
                      }
                      onCreateTopic={
                        message.virtualType === "topic_source"
                          ? undefined
                          : onCreateTopic
                      }
                      onInsertMention={onInsertMention}
                      onOpenTopic={onOpenTopic}
                      onMultiSelect={
                        message.virtualType !== "topic_source" &&
                        isMessageForwardable(message)
                          ? onStartMessageSelection
                          : undefined
                      }
                      onReeditRevoked={onReeditRevokedMessage}
                      onLocateReply={
                        message.virtualType === "topic_source"
                          ? undefined
                          : navigation?.onLocateReplyMessage
                      }
                      onReply={
                        message.virtualType === "topic_source"
                          ? undefined
                          : onReplyToMessage
                      }
                      onRevoke={
                        message.virtualType === "topic_source"
                          ? undefined
                          : onRevokeMessage
                      }
                      onSetReaction={
                        message.virtualType === "topic_source"
                          ? undefined
                          : onSetMessageReaction
                      }
                      onRespondToChoice={
                        message.virtualType === "topic_source"
                          ? undefined
                          : onRespondToChoice
                      }
                      onToggleSelected={onToggleMessageSelection}
                      selectable={
                        message.virtualType !== "topic_source" &&
                        isMessageForwardable(message)
                      }
                      selected={messageSelection?.selectedMessageIds.has(
                        message.id
                      )}
                      selectionMode={messageSelection?.active}
                    />
                  )}
                </div>
              </React.Fragment>
            ))}
            {status && (
              <div
                className="w-fit max-w-[75%] rounded-2xl bg-muted px-3 py-2 text-sm text-muted-foreground"
                data-testid="conversation-status-bubble"
              >
                <ConversationStatusIndicator status={status} />
              </div>
            )}
            {navigation?.loadingAfter && (
              <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />
                <span>正在加载更新消息</span>
              </div>
            )}
          </div>
        </ScrollArea>
        {(pendingNewMessageCount > 0 ||
          navigation?.viewMode === "history" ||
          navigation?.hasMoreAfter) && (
          <Button
            className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            onClick={handleJumpToLatest}
            size="sm"
            type="button"
            variant="secondary"
          >
            <ArrowDown className="size-4" />
            {navigation?.viewMode === "history"
              ? navigation.pendingLatestMessageCount > 0
                ? `${navigation.pendingLatestMessageCount} 条新消息`
                : "回到最新消息"
              : navigation?.hasMoreAfter
                ? "查看最新消息"
                : `${pendingNewMessageCount} 条新消息`}
          </Button>
        )}
      </div>
    )
  }
)

function isMessageAvailable(message: ConversationPanelMessage) {
  return message.body.type !== "revoked" && message.body.type !== "unsupported"
}

function isMessageForwardable(message: ConversationPanelMessage) {
  return isMessageAvailable(message) && message.body.type !== "choice"
}

const messageTimeMarkerThresholdMs = 60 * 60 * 1000

function noop() {}

function noopRegistration() {
  return noop
}

function shouldShowMessageTimeMarker(
  previousMessage: ConversationPanelMessage | undefined,
  message: ConversationPanelMessage
) {
  if (!previousMessage) {
    return false
  }

  const previousTime = new Date(previousMessage.createdAt).getTime()
  const messageTime = new Date(message.createdAt).getTime()
  if (Number.isNaN(previousTime) || Number.isNaN(messageTime)) {
    return false
  }

  return messageTime - previousTime > messageTimeMarkerThresholdMs
}
