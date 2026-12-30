import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { Copy01Icon } from "@hugeicons/core-free-icons"
import { SendNamecardButton } from "@/components/send-namecard-button"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { Button as BeButton } from "@/components/motion/button/base"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import type { DesktopContactDirectory } from "../../../shared/account-data"

type ProfileType = "user" | "app" | "group"

type ProfileContextValue = {
  targetId: string
  currentUserId: string
  currentUserName: string
  currentUserEmail: string
  theme: "light" | "dark"
  onOpenConversation: (type: "user" | "app", id: string) => Promise<void>
  onFocusConversation: () => void
}

const ProfileContext = createContext<ProfileContextValue | null>(null)

export function ContactProfileProvider({
  children,
  ...value
}: ProfileContextValue & { children: ReactNode }) {
  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>
}

export function ContactProfilePopover({
  children,
  type,
  id,
  fallbackName = "",
  fallbackMemberCount,
  triggerClassName,
}: {
  children: ReactNode
  type: ProfileType
  id: string
  fallbackName?: string
  fallbackMemberCount?: number
  triggerClassName?: string
}) {
  const context = useContext(ProfileContext)
  if (!context || !id) return <>{children}</>
  return (
    <ActiveContactProfilePopover
      {...context}
      type={type}
      id={id}
      fallbackName={fallbackName}
      fallbackMemberCount={fallbackMemberCount}
      triggerClassName={triggerClassName}
    >
      {children}
    </ActiveContactProfilePopover>
  )
}

function ActiveContactProfilePopover({
  children,
  type,
  id,
  fallbackName,
  fallbackMemberCount,
  triggerClassName,
  targetId,
  currentUserId,
  currentUserName,
  currentUserEmail,
  theme,
  onOpenConversation,
  onFocusConversation,
}: ProfileContextValue & {
  children: ReactNode
  type: ProfileType
  id: string
  fallbackName: string
  fallbackMemberCount?: number
  triggerClassName?: string
}) {
  const { showToast } = useAnimatedToast()
  const [open, setOpen] = useState(false)
  const navigatedToConversationRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [openingAvatar, setOpeningAvatar] = useState(false)
  const [snapshot, setSnapshot] = useState<{
    targetId: string
    data: DesktopContactDirectory
  } | null>(null)
  const directory = snapshot?.targetId === targetId ? snapshot.data : null
  const matches = (entry: { id: string }) => entry.id.toLowerCase() === id.toLowerCase()
  const user = type === "user" ? directory?.users.find(matches) : undefined
  const app = type === "app" ? directory?.apps.find(matches) : undefined
  const group = type === "group" ? directory?.groups.find(matches) : undefined
  const isSelf = type === "user" && id.toLowerCase() === currentUserId.toLowerCase()
  const name =
    (user && (user.nickname || user.name)) ||
    app?.name ||
    group?.name ||
    (isSelf && currentUserName) ||
    fallbackName ||
    (type === "user" ? "用户" : type === "app" ? "应用" : "群聊")

  useEffect(() => {
    if (!open || !window.desktop) return
    let cancelled = false
    const { sdkOffice, accountData } = window.desktop
    const request = sdkOffice
      ? sdkOffice.directory({ targetId, refresh: "if-missing" })
      : accountData.getContacts(targetId)
    void request
      .then((result) => {
        if (cancelled) return
        if (result.ok) setSnapshot({ targetId, data: result.data })
        // 离线且尚无目录快照时，仍可查看消息附带的姓名或应用名。
        else if (sdkOffice && ["directory_not_ready", "offline"].includes(result.error.code)) return
        else showToast({ title: result.error.message, status: "error" })
      })
      .catch(() => {
        if (!cancelled) showToast({ title: "无法读取联系人资料", status: "error" })
      })
    return () => {
      cancelled = true
    }
  }, [open, targetId, showToast])

  async function openAvatarPreview() {
    if (openingAvatar) return
    setOpeningAvatar(true)
    try {
      if (window.desktop?.sdkMedia) {
        const result = await window.desktop.sdkMedia.previewAvatar({ targetId, type, id, name })
        if (!result.ok) {
          if (result.error.code === "avatar_not_found") {
            showToast({ title: "暂无可预览的头像", status: "info" })
            return
          }
          throw new Error(result.error.message)
        }
        setOpen(false)
        return
      }
      const avatar = await window.desktop!.accountData.getAvatar({
        targetId,
        type,
        id,
        theme,
        refresh: true,
      })
      if (!avatar.ok) throw new Error(avatar.error.message)
      if (avatar.data.status !== "ready") {
        showToast({ title: "暂无可预览的头像", status: "info" })
        return
      }
      setOpen(false)
      const result = await window.desktop!.media.openPreview({
        targetId,
        avatar: { type, id, theme },
        conversationName: name,
      })
      if (!result.ok) throw new Error(result.error.message)
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : "头像预览失败", status: "error" })
    } finally {
      setOpeningAvatar(false)
    }
  }

  async function handleAction() {
    if (busy || isSelf || type === "group") return
    setBusy(true)
    try {
      await onOpenConversation(type, id)
      navigatedToConversationRef.current = true
      setOpen(false)
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : "操作失败", status: "error" })
    } finally {
      setBusy(false)
    }
  }

  const canMessage = type === "app" || (type === "user" && !isSelf)
  const details: Array<{ label: string; value: string | undefined }> =
    type === "user"
      ? [
          { label: "姓名", value: user?.name || (isSelf ? currentUserName : fallbackName) },
          { label: "昵称", value: user?.nickname },
          { label: "邮箱", value: user?.email || (isSelf ? currentUserEmail : "") },
          { label: "电话", value: user?.phone },
          {
            label: "状态",
            value: user?.online == null ? undefined : user.online ? "在线" : "离线",
          },
        ]
      : type === "app"
        ? [
            { label: "描述", value: app?.description },
            {
              label: "状态",
              value: app?.online == null ? undefined : app.online ? "在线" : "离线",
            },
          ]
        : [
            {
              label: "成员",
              value:
                group || fallbackMemberCount !== undefined
                  ? `${group?.memberCount ?? fallbackMemberCount} 人`
                  : undefined,
            },
            { label: "状态", value: group ? (group.joined ? "已加入" : "未加入") : undefined },
            {
              label: "可见性",
              value:
                group?.visibility === "public"
                  ? "公开"
                  : group?.visibility === "private"
                    ? "私有"
                    : undefined,
            },
          ]
  const visibleDetails = details.filter((detail): detail is { label: string; value: string } =>
    Boolean(detail.value?.trim()),
  )

  async function copyDetail(value: string) {
    try {
      const result = await window.desktop!.copyText(value)
      if (!result.ok) throw new Error(result.error.message)
      showToast({ status: "success", title: "已复制" })
    } catch (error) {
      showToast({
        status: "error",
        title: "复制失败",
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setSnapshot(null)
      }}
    >
      <PopoverTrigger
        type="button"
        aria-label={`${name}资料`}
        className={cn(
          "inline-flex shrink-0 cursor-pointer appearance-none rounded-sm bg-transparent p-0 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          triggerClassName,
        )}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        onCloseAutoFocus={(event) => {
          if (navigatedToConversationRef.current) {
            event.preventDefault()
            onFocusConversation()
          }
          navigatedToConversationRef.current = false
        }}
        align="start"
        side="right"
        sideOffset={8}
        className="w-72 max-w-[calc(100vw-2rem)]"
      >
        <div className="flex flex-col gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label={`预览${name}头像`}
              className="shrink-0 cursor-zoom-in rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-wait"
              disabled={openingAvatar}
              onClick={() => void openAvatarPreview()}
            >
              <EntityAvatar
                key={directory ? "ready" : "pending"}
                targetId={targetId}
                type={type}
                id={id}
                theme={theme}
                size={56}
                label={name}
                refresh
              />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium" title={name}>
                {name}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {type === "user"
                  ? "用户资料"
                  : type === "app"
                    ? app?.description || "应用资料"
                    : "群聊资料"}
              </div>
            </div>
          </div>
          {visibleDetails.length > 0 && (
            <div className="divide-y divide-border rounded-lg border border-border px-3 py-1 text-sm">
              {visibleDetails.map((detail) => (
                <ProfileDetail
                  key={detail.label}
                  label={detail.label}
                  value={detail.value}
                  onCopy={() => void copyDetail(detail.value)}
                />
              ))}
            </div>
          )}
          <div className="grid gap-2">
            {(canMessage || isSelf) && (
              <BeButton
                type="button"
                className="w-full bg-xgui-brand text-background hover:bg-xgui-brand-4 hover:text-background active:bg-xgui-brand-5"
                disabled={busy || !canMessage}
                onClick={() => void handleAction()}
              >
                {busy ? "处理中…" : "发消息"}
              </BeButton>
            )}
            <SendNamecardButton targetId={targetId} target={{ type, id }} />
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ProfileDetail({
  label,
  value,
  onCopy,
}: {
  label: string
  value: string
  onCopy: () => void
}) {
  const valueRef = useRef<HTMLSpanElement>(null)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className="flex min-w-0 gap-3 py-2"
          onContextMenu={() => {
            if (!valueRef.current) return
            const selection = window.getSelection()
            if (!selection) return
            const range = document.createRange()
            range.selectNodeContents(valueRef.current)
            selection.removeAllRanges()
            selection.addRange(range)
          }}
        >
          <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
          <span ref={valueRef} className="ml-auto min-w-0 break-words text-right select-text">
            {value}
          </span>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onCopy}>
          <HugeiconsIcon icon={Copy01Icon} aria-hidden />
          复制
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
