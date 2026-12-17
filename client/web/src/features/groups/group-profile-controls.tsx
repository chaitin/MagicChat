import { useEffect, useId, useRef, useState } from "react"
import { Camera, Check, Pencil, X } from "lucide-react"
import type { ClientConversationMember } from "@/lib/client-data-api"
import { GroupAvatar } from "@/components/group-avatar"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"

export function GroupConversationNameControl({
  canChangeName,
  name,
  onSave,
  saving,
}: {
  canChangeName: boolean
  name: string
  onSave: (name: string) => Promise<void> | void
  saving: boolean
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState(name)
  const trimmedDraftName = draftName.trim()
  const saveDisabled =
    trimmedDraftName === "" || trimmedDraftName === name.trim()

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  function startEditing() {
    if (saving) {
      return
    }

    setDraftName(name)
    setEditing(true)
  }

  function cancelEditing() {
    if (saving) {
      return
    }

    setDraftName(name)
    setEditing(false)
  }

  async function saveName() {
    if (saveDisabled || saving) {
      return
    }

    try {
      await onSave(trimmedDraftName)
      setEditing(false)
    } catch {
      return
    }
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor={inputId}>群聊名称</Label>
      <div className="flex min-w-0 items-center gap-2">
        <Input
          disabled={!editing || saving}
          id={inputId}
          maxLength={120}
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              void saveName()
            }
            if (event.key === "Escape") {
              event.preventDefault()
              cancelEditing()
            }
          }}
          ref={inputRef}
          value={editing ? draftName : name}
        />
        {canChangeName && editing ? (
          <>
            <Button
              aria-label="保存群聊名称"
              disabled={saveDisabled || saving}
              onClick={() => void saveName()}
              size="icon-sm"
              type="button"
            >
              <Check className="size-4" />
            </Button>
            <Button
              aria-label="取消修改群聊名称"
              disabled={saving}
              onClick={cancelEditing}
              size="icon-sm"
              type="button"
              variant="outline"
            >
              <X className="size-4" />
            </Button>
          </>
        ) : canChangeName ? (
          <Button
            aria-label="修改群聊名称"
            disabled={saving}
            onClick={startEditing}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <Pencil className="size-4" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function GroupConversationAnnouncementControl({
  announcement,
  canChange,
  onEdit,
}: {
  announcement: string
  canChange: boolean
  onEdit: () => void
}) {
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>群公告</Label>
        {canChange && (
          <Button
            aria-label="修改群公告"
            onClick={onEdit}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <Pencil className="size-4" />
          </Button>
        )}
      </div>
      <div className="min-h-16 rounded-md border bg-muted/30 px-3 py-2 text-sm break-words whitespace-pre-wrap text-muted-foreground">
        {announcement || "暂无群公告"}
      </div>
    </div>
  )
}

export function GroupConversationAvatarControl({
  avatar,
  canChangeAvatar,
  members,
  name,
  onClick,
}: {
  avatar: string
  canChangeAvatar: boolean
  members: ClientConversationMember[]
  name: string
  onClick: () => void
}) {
  const avatarNode = (
    <GroupAvatar
      avatar={avatar}
      className="size-20"
      members={members}
      name={name}
    />
  )

  if (!canChangeAvatar) {
    return avatarNode
  }

  return (
    <Button
      aria-haspopup="dialog"
      aria-label="更换群头像"
      className="group/group-avatar-change relative h-auto overflow-hidden rounded-sm bg-muted p-0 hover:bg-background"
      onClick={onClick}
      type="button"
      variant="ghost"
    >
      {avatarNode}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-sm bg-foreground/40 text-background opacity-0 transition-opacity group-hover/group-avatar-change:opacity-100 group-focus-visible/group-avatar-change:opacity-100"
      >
        <Camera className="size-5" />
      </span>
    </Button>
  )
}
