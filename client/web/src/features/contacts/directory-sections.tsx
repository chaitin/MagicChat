import { useDirectoryFeedback } from "@/components/contacts/directory-feedback"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import type { DirectorySelection } from "@/components/contacts/contact-directory"
import {
  directoryItemKey,
  isDirectorySelection,
} from "@/components/contacts/contact-directory"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { SidebarMenu, SidebarMenuItem } from "@/components/ui/sidebar"
import type { ContactApp, ContactGroup } from "@/lib/client-data-api"
import { cn } from "@/lib/utils"
import { AppListItem, GroupListItem } from "./directory-items"

export function DirectoryList({
  ariaLabel,
  children,
}: {
  ariaLabel: string
  children: ReactNode
}) {
  return (
    <SidebarMenu aria-label={ariaLabel} className="px-2 pb-3" role="listbox">
      {children}
    </SidebarMenu>
  )
}

export function DirectorySectionCollapsible({
  children,
  count,
  defaultOpen = false,
  forceOpen = false,
  title,
}: {
  children: ReactNode
  count: number
  defaultOpen?: boolean
  forceOpen?: boolean
  title: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  const previousCount = useRef(count)
  const visible = forceOpen || open

  useEffect(() => {
    if (forceOpen) {
      return
    }

    const lastCount = previousCount.current
    previousCount.current = count
    if (lastCount === 0 && count > 0) {
      setOpen(true)
    } else if (lastCount > 0 && count === 0) {
      setOpen(false)
    }
  }, [count, forceOpen])

  return (
    <Collapsible
      className="mx-4 overflow-hidden rounded-md border"
      onOpenChange={(nextOpen) => {
        if (!forceOpen) {
          setOpen(nextOpen)
        }
      }}
      open={visible}
    >
      <CollapsibleTrigger asChild>
        <Button
          aria-label={title}
          className="w-full justify-between rounded-none px-4 hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent"
          size="lg"
          type="button"
          variant="ghost"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ChevronRight
              className={cn(
                "size-4 shrink-0 transition-transform",
                visible && "rotate-90"
              )}
            />
            <span className="truncate">{title}</span>
          </span>
          <Badge variant="secondary">{count}</Badge>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function GroupDirectoryList({
  activeSelection,
  ariaLabel,
  groups,
  onSelect,
  onStartGroupConversation,
  openingDirectoryItemKey,
}: {
  activeSelection: DirectorySelection | null
  ariaLabel: string
  groups: ContactGroup[]
  onSelect: (selection: DirectorySelection) => void
  onStartGroupConversation: (group: ContactGroup) => void
  openingDirectoryItemKey: string
}) {
  return (
    <DirectoryList ariaLabel={ariaLabel}>
      {groups.map((group) => (
        <GroupListItem
          key={group.id}
          group={group}
          selected={isDirectorySelection(activeSelection, "group", group.id)}
          onSelect={() => onSelect({ id: group.id, type: "group" })}
          onStartConversation={() => onStartGroupConversation(group)}
          startingConversation={
            openingDirectoryItemKey === directoryItemKey("group", group.id)
          }
        />
      ))}
      {groups.length === 0 && <DirectoryEmptyState label={ariaLabel} />}
    </DirectoryList>
  )
}

export function AppDirectoryList({
  activeSelection,
  apps,
  ariaLabel,
  onSelect,
  onStartAppConversation,
  openingDirectoryItemKey,
}: {
  activeSelection: DirectorySelection | null
  apps: ContactApp[]
  ariaLabel: string
  onSelect: (selection: DirectorySelection) => void
  onStartAppConversation: (app: ContactApp) => void
  openingDirectoryItemKey: string
}) {
  return (
    <DirectoryList ariaLabel={ariaLabel}>
      {apps.map((app) => (
        <AppListItem
          key={app.id}
          app={app}
          selected={isDirectorySelection(activeSelection, "app", app.id)}
          onSelect={() => onSelect({ id: app.id, type: "app" })}
          onStartConversation={() => onStartAppConversation(app)}
          startingConversation={
            openingDirectoryItemKey === directoryItemKey("app", app.id)
          }
        />
      ))}
      {apps.length === 0 && <DirectoryEmptyState label={ariaLabel} />}
    </DirectoryList>
  )
}

export function DirectoryEmptyState({ label }: { label: string }) {
  const feedback = useDirectoryFeedback()
  if (feedback) return null
  return (
    <SidebarMenuItem>
      <div className="px-3 py-8 text-center text-sm text-muted-foreground">
        没有匹配的{label}
      </div>
    </SidebarMenuItem>
  )
}
