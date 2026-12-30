import * as React from "react"
import { Bot, NotificationOff, Pin } from "@/components/icons"
import { ConversationListItemMenu } from "@/components/conversation-list-item-menu"
import { ConversationAvatar } from "@/components/conversation/conversation-avatar"
import { Badge } from "@/components/ui/badge"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { formatActivityTime } from "@/lib/activity-time"
import type {
  ClientConversation,
  ClientMessage,
  ClientUser,
  ContactApp,
  ContactUser,
} from "@/lib/client-data-api"
import { getConversationDisplayName } from "@/lib/conversation-avatar-presentation"
import { isBuiltinAssistantConversation } from "@/lib/client-data-state"
import { createConversationMentionLabelResolver } from "@/lib/conversation-mention-labels"
import { cn } from "@/lib/utils"
import {
  getConversationListDescription,
  getConversationListPreview,
} from "./conversation-preview"

type ConversationSidebarRowProps = {
  appsById: ReadonlyMap<string, ContactApp>
  contactsById: ReadonlyMap<string, ContactUser>
  conversation: ClientConversation
  currentUser: ClientUser
  dismissing: boolean
  draftText?: string
  lastCachedMessage?: ClientMessage
  muting: boolean
  nested: boolean
  onDismiss: (conversation: ClientConversation) => void
  onMutedChange: (conversation: ClientConversation, muted: boolean) => void
  onPinnedChange: (conversation: ClientConversation, pinned: boolean) => void
  onRender?: (conversationId: string) => void
  onSelect: (conversationId: string) => void
  pinning: boolean
  selected: boolean
}

export const ConversationSidebarRow = React.memo(
  function ConversationSidebarRow({
    appsById,
    contactsById,
    conversation,
    currentUser,
    dismissing,
    draftText,
    lastCachedMessage,
    muting,
    nested,
    onDismiss,
    onMutedChange,
    onPinnedChange,
    onRender,
    onSelect,
    pinning,
    selected,
  }: ConversationSidebarRowProps) {
    onRender?.(conversation.id)
    const lastMessageTime = formatActivityTime(
      conversation.lastMessageAt ?? conversation.createdAt
    )
    const preview = getConversationListPreview({
      draftText,
      hasUnreadMention:
        conversation.lastMentionedSeq > conversation.lastReadSeq,
      hasUnreadChoice: conversation.lastChoiceSeq > conversation.lastReadSeq,
      lastChoiceSeq: conversation.lastChoiceSeq,
      lastMentionedSeq: conversation.lastMentionedSeq,
      messageDescription: getConversationListDescription(
        conversation,
        lastCachedMessage,
        createConversationMentionLabelResolver({
          appsById,
          contactsById,
          conversation,
          currentUser,
        }),
        currentUser,
        contactsById,
        appsById
      ),
      selected,
    })
    return (
      <ConversationListItemMenu
        dismissing={dismissing}
        muted={Boolean(conversation.notificationMuted)}
        muting={muting}
        onDismiss={() => onDismiss(conversation)}
        onMutedChange={(muted) => onMutedChange(conversation, muted)}
        onPinnedChange={(pinned) => onPinnedChange(conversation, pinned)}
        pinned={!nested && Boolean(conversation.pinned)}
        pinning={pinning}
        showPinAction={!nested && !isBuiltinAssistantConversation(conversation)}
      >
        <SidebarMenuItem
          className={cn(nested && "ml-4 w-[calc(100%-1rem)]")}
          data-conversation-list-item-trigger
        >
          <SidebarMenuButton
            className={cn(
              "gap-3 data-active:bg-(--weui-brand-1) data-active:hover:bg-(--weui-brand-1)",
              nested ? "h-14 py-1.5" : "h-16 py-2",
              !nested &&
                conversation.pinned &&
                "bg-neutral-100 hover:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-900"
            )}
            isActive={selected}
            onClick={() => onSelect(conversation.id)}
            size="lg"
            type="button"
          >
            <ConversationListAvatar conversation={conversation} />
            <div className="min-w-0 flex-1 overflow-hidden">
              <div className="flex w-full min-w-0 items-center justify-between gap-2 overflow-hidden text-sm leading-snug font-medium underline-offset-4">
                <span className="flex min-w-0 flex-1 items-center overflow-hidden">
                  <span className="block min-w-0 flex-1 truncate">
                    {nested
                      ? conversation.name
                      : getConversationDisplayName(conversation)}
                  </span>
                  {conversation.topic?.archived && (
                    <span className="ml-1.5 shrink-0 text-[10px] font-normal text-muted-foreground">
                      已关闭
                    </span>
                  )}
                </span>
                {lastMessageTime && (
                  <span className="shrink-0 pr-2 text-xs font-normal text-muted-foreground">
                    {lastMessageTime}
                  </span>
                )}
              </div>
              <p className="flex w-full min-w-0 items-center gap-0.5 text-left text-xs leading-normal font-normal text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">
                  {preview.alertLabel && (
                    <span className="mr-1 font-medium text-rose-700 dark:text-rose-300">
                      {preview.alertLabel}
                    </span>
                  )}
                  <span>{preview.description}</span>
                </span>
                {((!nested && conversation.pinned) ||
                  conversation.notificationMuted) && (
                  <span className="mr-2 flex shrink-0 items-center gap-0.5">
                    {!nested && conversation.pinned && (
                      <Pin aria-label="已置顶" className="size-3! shrink-0" />
                    )}
                    {conversation.notificationMuted && (
                      <NotificationOff
                        aria-label="消息免打扰"
                        className="size-3! shrink-0"
                      />
                    )}
                  </span>
                )}
              </p>
            </div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </ConversationListItemMenu>
    )
  }
)

function ConversationListAvatar({
  conversation,
}: {
  conversation: ClientConversation
}) {
  const sourceSender = conversation.topic?.sourceSender
  return (
    <div className="relative shrink-0">
      {conversation.type === "topic" && sourceSender ? (
        <Avatar className="size-8 rounded-full bg-muted after:rounded-full">
          {sourceSender.avatar && (
            <ProfileAvatarImage
              ownerId={sourceSender.id}
              ownerKind={sourceSender.type}
              alt={sourceSender.name}
              className="rounded-full"
              src={sourceSender.avatar}
            />
          )}
          <AvatarFallback
            aria-label={sourceSender.name}
            className="rounded-full"
          >
            {sourceSender.type === "app" ? (
              <Bot className="size-1/2" />
            ) : (
              getConversationInitial(sourceSender.name)
            )}
          </AvatarFallback>
        </Avatar>
      ) : (
        <ConversationAvatar className="size-10" conversation={conversation} />
      )}
      {conversation.unreadCount > 0 && (
        <span className="absolute top-0 right-0 z-10 translate-x-1/3 -translate-y-1/3">
          {conversation.notificationMuted ? (
            <span
              aria-label="有未读消息"
              className="block size-2 rounded-full bg-red-500"
            />
          ) : (
            <ConversationUnreadBadge count={conversation.unreadCount} />
          )}
        </span>
      )}
    </div>
  )
}

function getConversationInitial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?"
}

function ConversationUnreadBadge({ count }: { count: number }) {
  return (
    <Badge
      aria-label={`${count} 条未读消息`}
      className="h-4 bg-red-500 px-1 py-0 text-[10px] leading-4 font-normal text-white hover:bg-red-500 dark:bg-red-500"
      variant="destructive"
    >
      {formatUnreadCount(count)}
    </Badge>
  )
}

function formatUnreadCount(count: number) {
  if (count > 99) {
    return "99+"
  }

  return String(count)
}
