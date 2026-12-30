import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import * as React from "react"
import { SendNamecardButton } from "@/components/send-namecard-button"
import { useNavigate } from "react-router"
import { Bot, LoaderCircle, UserRound } from "@/components/icons"
import { toast } from "sonner"

import { useOptionalClientData } from "@/lib/client-data-context"
import { useOptionalClientProfileContext } from "@/lib/client-profile-context"
import { useContactProfileResult } from "@/features/contacts/use-contact-profile"
import { cn } from "@/lib/utils"
import { AvatarPreviewDialog } from "@/components/avatar-preview-dialog"
import {
  UserProfilePopoverLink,
  type UserProfile,
} from "@/components/user-profile-popover"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

type AppProfilePopoverProps = {
  appId: string | null
  children: React.ReactNode
  fallbackProfile?: AppProfile | null
  triggerAriaLabel?: string
  triggerClassName?: string
}

type AppProfile = {
  avatar: string
  creatorUserId?: string | null
  description: string
  id: string
  name: string
  online?: boolean
}

export function AppProfilePopover({
  appId,
  children,
  fallbackProfile,
  triggerAriaLabel,
  triggerClassName,
}: AppProfilePopoverProps) {
  const [open, setOpen] = React.useState(false)
  const [preview, setPreview] = React.useState<AppProfile | null>(null)
  if (!appId) return <>{children}</>
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={triggerAriaLabel}
          className={cn(
            "inline-flex cursor-pointer appearance-none rounded-sm border-0 bg-transparent p-0 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
            triggerClassName
          )}
          type="button"
        >
          {children}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-72 max-w-[calc(100vw-2rem)] overflow-hidden"
          side="right"
          sideOffset={8}
        >
          {open && (
            <AppProfileDetails
              key={appId}
              appId={appId}
              fallback={fallbackProfile?.id === appId ? fallbackProfile : null}
              close={() => setOpen(false)}
              preview={setPreview}
            />
          )}
        </PopoverContent>
      </Popover>
      {preview?.id === appId && (
        <AvatarPreviewDialog
          label={preview.name + "头像预览"}
          onOpenChange={(value) => {
            if (!value) setPreview(null)
          }}
          open
        >
          <Avatar className="size-full rounded-sm bg-muted after:rounded-sm">
            {preview.avatar && (
              <ProfileAvatarImage
                ownerId={preview.id}
                ownerKind={"app"}
                alt={preview.name}
                className="rounded-sm"
                src={preview.avatar}
              />
            )}
            <AvatarFallback className="rounded-sm">
              <Bot className="size-20" />
            </AvatarFallback>
          </Avatar>
        </AvatarPreviewDialog>
      )}
    </>
  )
}

function AppProfileDetails({
  appId,
  fallback,
  close,
  preview,
}: {
  appId: string
  fallback: AppProfile | null
  close: () => void
  preview: (profile: AppProfile) => void
}) {
  const navigate = useNavigate()
  const data = useOptionalClientData()
  const context = useOptionalClientProfileContext()
  const cached =
    context?.store.getApp(appId) ??
    data?.contactApps.find((app) => app.id === appId)
  const selection = React.useMemo(
    () => ({ type: "app" as const, id: appId }),
    [appId]
  )
  const { profile, loading } = useContactProfileResult({
    selection,
    cached: cached ? { type: "app", app: cached } : null,
    accountId: data?.me.id ?? context?.store.getCurrentUserId() ?? "",
  })
  const currentProfile =
    profile?.type === "app"
      ? profile.app
      : loading && fallback
        ? { ...fallback, online: undefined }
        : null
  const creator = currentProfile?.creatorUserId
  const developer =
    context?.store.getUser(creator) ??
    (creator && data
      ? (data.usersById?.[creator] ??
        resolveDeveloper(creator, data.me, data.contacts))
      : null)
  const ensureUsers = data?.ensureUsers
  React.useEffect(() => {
    if (creator && !developer && ensureUsers)
      void ensureUsers([creator]).catch(() => toast.error("无法加载开发者资料"))
  }, [creator, developer, ensureUsers])
  const openAppConversation =
    context?.openAppConversation ?? data?.openAppConversation
  const [openingConversation, setOpeningConversation] = React.useState(false)
  if (!currentProfile || !openAppConversation)
    return (
      <div role="status">
        {loading ? "正在加载应用资料…" : "应用资料不可用"}
      </div>
    )
  async function handleStartConversation() {
    if (openingConversation || !openAppConversation) {
      return
    }

    setOpeningConversation(true)

    try {
      const conversation = await openAppConversation(appId)
      close()
      navigate(`/chat/${encodeURIComponent(conversation.id)}`)
    } catch {
      toast.error("无法发起应用会话")
    } finally {
      setOpeningConversation(false)
    }
  }

  function handleAvatarPreview() {
    close()
    if (currentProfile) preview(currentProfile)
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <button
          aria-haspopup="dialog"
          aria-label={`预览${currentProfile.name}头像`}
          className="shrink-0 cursor-pointer rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={handleAvatarPreview}
          type="button"
        >
          <Avatar className="size-14 rounded-sm bg-muted after:rounded-sm">
            {currentProfile.avatar && (
              <ProfileAvatarImage
                alt={currentProfile.name}
                ownerKind="app"
                ownerId={appId}
                className="rounded-sm"
                src={currentProfile.avatar}
              />
            )}
            <AvatarFallback className="rounded-sm">
              <Bot className="size-5" />
            </AvatarFallback>
          </Avatar>
        </button>
        <div className="min-w-0 flex-1">
          <div
            className="truncate text-sm font-medium"
            title={currentProfile.name}
          >
            {currentProfile.name}
          </div>
          <div
            className="truncate text-xs text-muted-foreground"
            title={currentProfile.description || "应用资料"}
          >
            {currentProfile.description || "应用资料"}
          </div>
        </div>
      </div>

      <div className="grid gap-1 text-sm">
        <AppProfileRow
          icon={<Bot className="size-4 text-muted-foreground" />}
          label="类型"
          value="应用"
        />
        {developer && (
          <AppProfileRow
            icon={<UserRound className="size-4 text-muted-foreground" />}
            label="开发者"
            value={<UserProfilePopoverLink profile={developer} />}
          />
        )}
        <AppProfileRow
          icon={<UserRound className="size-4 text-muted-foreground" />}
          label="状态"
          value={
            currentProfile.online == null
              ? "未知"
              : currentProfile.online
                ? "在线"
                : "离线"
          }
        />
      </div>

      <div className="grid gap-2">
        <Button
          className="w-full"
          disabled={openingConversation}
          onClick={() => void handleStartConversation()}
          type="button"
        >
          {openingConversation && (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          )}
          发消息
        </Button>
        <SendNamecardButton target={{ type: "app", id: currentProfile.id }} />
      </div>
    </div>
  )
}

function resolveDeveloper(
  creatorUserId: string | null | undefined,
  me: UserProfile,
  contacts: UserProfile[]
) {
  if (!creatorUserId) {
    return null
  }

  const normalizedCreatorId = creatorUserId.toLowerCase()
  if (me.id.toLowerCase() === normalizedCreatorId) {
    return me
  }

  return (
    contacts.find(
      (contact) => contact.id.toLowerCase() === normalizedCreatorId
    ) ?? null
  )
}

function AppProfileRow({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode
  label: string
  value: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-start gap-3 border-b py-2 last:border-b-0">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
      <div
        className="min-w-0 flex-1 truncate"
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </div>
    </div>
  )
}
