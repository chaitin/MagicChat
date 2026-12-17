import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import { type MouseEvent, type ReactNode } from "react"
import { Bot, Loader2Icon, MessageCircle } from "lucide-react"
import { GroupAvatar } from "@/components/group-avatar"
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
} from "@/components/ui/avatar"
import {
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import type {
  ContactApp,
  ContactGroup,
  ContactUser,
} from "@/lib/client-data-api"
import { cn } from "@/lib/utils"

export function AppListItem({
  app,
  onSelect,
  onStartConversation,
  selected,
  startingConversation,
}: {
  app: ContactApp
  onSelect: () => void
  onStartConversation: () => void
  selected: boolean
  startingConversation: boolean
}) {
  return (
    <DirectoryListItem
      actionDisabled={false}
      actionLabel={`与 ${app.name} 对话`}
      actionLoading={startingConversation}
      media={
        <Avatar className="rounded-sm bg-muted after:rounded-sm">
          {app.avatar && (
            <ProfileAvatarImage
              alt={app.name}
              ownerId={app.id}
              ownerKind="app"
              className="rounded-sm"
              src={app.avatar}
            />
          )}
          <AvatarFallback className="rounded-sm">
            <Bot className="size-4" />
          </AvatarFallback>
          <ContactAvatarBadge online={app.online} />
        </Avatar>
      }
      onAction={onStartConversation}
      onSelect={onSelect}
      selected={selected}
      title={app.name}
    />
  )
}

export function GroupListItem({
  group,
  onSelect,
  onStartConversation,
  selected,
  startingConversation,
}: {
  group: ContactGroup
  onSelect: () => void
  onStartConversation: () => void
  selected: boolean
  startingConversation: boolean
}) {
  return (
    <DirectoryListItem
      actionDisabled={false}
      actionLabel={group.joined ? `进入 ${group.name}` : `加入 ${group.name}`}
      actionLoading={startingConversation}
      media={
        <GroupAvatar
          groupId={group.id}
          avatar={group.avatar}
          className="size-8"
          members={group.avatarMembers}
          name={group.name}
        />
      }
      onAction={onStartConversation}
      onSelect={onSelect}
      selected={selected}
      title={group.name}
    />
  )
}

export function ContactListItem({
  canStartConversation,
  contact,
  onSelect,
  onStartConversation,
  selected,
  startingConversation,
  size = "default",
}: {
  canStartConversation: boolean
  contact: ContactUser
  onSelect: () => void
  onStartConversation: () => void
  selected: boolean
  startingConversation: boolean
  size?: "default" | "sm"
}) {
  const displayName = getContactDisplayName(contact)
  const title = getContactItemTitle(contact)

  return (
    <DirectoryListItem
      actionLabel={canStartConversation ? `与 ${title} 对话` : undefined}
      actionLoading={startingConversation}
      media={
        <Avatar
          className="rounded-sm bg-muted after:rounded-sm"
          data-testid="contact-avatar"
        >
          {contact.avatar && (
            <ProfileAvatarImage
              alt={displayName}
              ownerId={contact.id}
              className="rounded-sm"
              src={contact.avatar}
            />
          )}
          <AvatarFallback className="rounded-sm">
            {getContactInitial(displayName)}
          </AvatarFallback>
          <ContactAvatarBadge online={contact.online} />
        </Avatar>
      }
      onAction={canStartConversation ? onStartConversation : undefined}
      onSelect={onSelect}
      selected={selected}
      size={size}
      title={title}
    />
  )
}

function DirectoryListItem({
  actionDisabled = false,
  actionLabel,
  actionLoading = false,
  media,
  onAction,
  onSelect,
  selected,
  size = "sm",
  title,
}: {
  actionDisabled?: boolean
  actionLabel?: string
  actionLoading?: boolean
  media: ReactNode
  onAction?: () => void
  onSelect: () => void
  selected: boolean
  size?: "default" | "sm"
  title: string
}) {
  function handleActionClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (!actionDisabled && onAction) {
      onAction()
    }
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        aria-label={title}
        aria-selected={selected}
        className={cn(
          "gap-2.5 data-active:bg-(--weui-brand-1) data-active:hover:bg-(--weui-brand-1)",
          onAction && "pr-8",
          size === "sm" ? "h-11" : "h-12"
        )}
        isActive={selected}
        onClick={onSelect}
        role="option"
        size="lg"
        type="button"
      >
        {media}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          <span className="block min-w-0 truncate">{title}</span>
        </span>
      </SidebarMenuButton>
      {onAction && actionLabel && (
        <SidebarMenuAction
          aria-label={actionLabel}
          className="right-2 size-6 disabled:pointer-events-none disabled:opacity-50 [&>svg]:size-3"
          disabled={actionLoading || actionDisabled}
          onClick={handleActionClick}
          showOnHover={!selected}
          type="button"
        >
          {actionLoading ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : (
            <MessageCircle />
          )}
        </SidebarMenuAction>
      )}
    </SidebarMenuItem>
  )
}

function ContactAvatarBadge({ online }: { online?: boolean }) {
  if (online == null) return null
  return (
    <AvatarBadge
      aria-label={online ? "在线" : "离线"}
      className={
        online ? "bg-emerald-500" : "bg-neutral-400 dark:bg-neutral-500"
      }
    />
  )
}

function getContactItemTitle(contact: { name: string; nickname: string }) {
  const nickname = contact.nickname.trim()

  return nickname || contact.name.trim()
}

function getContactDisplayName(contact: { name: string; nickname: string }) {
  return contact.nickname || contact.name
}

function getContactInitial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?"
}
