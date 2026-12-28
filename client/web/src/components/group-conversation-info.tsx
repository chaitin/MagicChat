import { useState } from "react"
import { X } from "@/components/icons"
import { toast } from "sonner"
import type { ClientConversationMember } from "@/lib/client-data-api"
import { useClientData } from "@/lib/client-data-context"
import { useProjects } from "@/features/projects/project-context"
import {
  CustomAvatarPicker,
  type CroppedAvatar,
} from "@/components/custom-avatar-picker"
import { GroupConversationProjects } from "@/components/group-conversation-projects"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { GroupAccessActions } from "@/features/groups/group-access-actions"
import { getErrorMessage } from "@/features/groups/group-error"
import {
  GroupConversationNameControl,
  GroupConversationAnnouncementControl,
  GroupConversationAvatarControl,
} from "@/features/groups/group-profile-controls"
import {
  getMemberDisplayName,
  compareConversationMembers,
} from "@/features/groups/group-members"
import { GroupMemberItem } from "@/features/groups/group-member-item"

type GroupConversationInfoProps = {
  conversationId: string
}

export function GroupConversationInfo({
  conversationId,
}: GroupConversationInfoProps) {
  const {
    getConversation,
    me,
    refreshConversations,
    removeGroupConversationMember,
    updateGroupConversationName,
    updateGroupConversationAnnouncement,
    updateGroupConversationAvatar,
  } = useClientData()
  const { projects, refreshProjects } = useProjects()
  const [announcementClearConfirmOpen, setAnnouncementClearConfirmOpen] =
    useState(false)
  const [announcementEditorOpen, setAnnouncementEditorOpen] = useState(false)
  const [announcementDraft, setAnnouncementDraft] = useState("")
  const [announcementSaving, setAnnouncementSaving] = useState(false)
  const conversation = getConversation(conversationId)
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false)
  const [avatarSaving, setAvatarSaving] = useState(false)
  const [memberRemovalSaving, setMemberRemovalSaving] = useState(false)
  const [memberRemovalTarget, setMemberRemovalTarget] =
    useState<ClientConversationMember | null>(null)
  const [nameSaving, setNameSaving] = useState(false)
  const [draftAvatarOverride, setDraftAvatarOverride] = useState<{
    avatar: string
    baseAvatar: string
    conversationId: string
  } | null>(null)

  if (!conversation) {
    return (
      <>
        <SheetHeader className="border-b">
          <SheetTitle>群聊信息</SheetTitle>
          <SheetDescription>群聊</SheetDescription>
        </SheetHeader>
        <div className="px-4 py-6 text-sm text-muted-foreground">
          会话信息不可用
        </div>
      </>
    )
  }

  const activeConversation = conversation
  const members = [...(activeConversation.members ?? [])].sort(
    compareConversationMembers
  )
  const currentMember = members.find((member) => member.id === me.id)
  const canManageGroup =
    currentMember?.role === "owner" || currentMember?.role === "admin"
  const isPublicGroup = activeConversation.visibility === "public"
  const conversationName = activeConversation.name
  const conversationAvatar = activeConversation.avatar
  const normalizedAnnouncementDraft = announcementDraft.trim()
  const announcementDraftLength = Array.from(normalizedAnnouncementDraft).length
  const announcementDraftTooLong = announcementDraftLength > 200
  const draftAvatar =
    draftAvatarOverride?.conversationId === activeConversation.id &&
    draftAvatarOverride.baseAvatar === conversationAvatar
      ? draftAvatarOverride.avatar
      : conversationAvatar

  async function handleAvatarSave(avatar: CroppedAvatar) {
    if (!canManageGroup || avatarSaving) {
      return
    }

    setAvatarSaving(true)
    try {
      const updatedConversation = await updateGroupConversationAvatar(
        activeConversation.id,
        avatar.file
      )
      setDraftAvatarOverride({
        avatar: updatedConversation.avatar,
        baseAvatar: updatedConversation.avatar,
        conversationId: updatedConversation.id,
      })
      setAvatarPickerOpen(false)
      toast.success("群头像已保存")
    } catch (error) {
      toast.error(getErrorMessage(error, "上传群头像失败"))
    } finally {
      setAvatarSaving(false)
    }
  }

  async function handleNameSave(name: string) {
    if (!canManageGroup || nameSaving) {
      return
    }

    setNameSaving(true)
    try {
      await updateGroupConversationName(activeConversation.id, name)
      toast.success("群聊名称已保存")
    } catch (error) {
      toast.error(getErrorMessage(error, "修改群聊名称失败"))
      throw error
    } finally {
      setNameSaving(false)
    }
  }

  function openAnnouncementEditor() {
    if (!canManageGroup || announcementSaving) {
      return
    }
    setAnnouncementDraft(activeConversation.announcement ?? "")
    setAnnouncementEditorOpen(true)
  }

  async function handleAnnouncementSave(announcement: string) {
    if (!canManageGroup || announcementSaving) {
      return
    }

    setAnnouncementSaving(true)
    try {
      await updateGroupConversationAnnouncement(
        activeConversation.id,
        announcement
      )
      setAnnouncementClearConfirmOpen(false)
      setAnnouncementEditorOpen(false)
      toast.success(announcement.trim() ? "群公告已保存" : "群公告已清空")
    } catch (error) {
      toast.error(getErrorMessage(error, "修改群公告失败"))
    } finally {
      setAnnouncementSaving(false)
    }
  }

  async function handleRemoveMember() {
    if (
      !canManageGroup ||
      !memberRemovalTarget ||
      memberRemovalSaving ||
      (memberRemovalTarget.type === "user" &&
        memberRemovalTarget.id === me.id) ||
      memberRemovalTarget.role === "owner"
    ) {
      return
    }

    const target = memberRemovalTarget
    setMemberRemovalSaving(true)
    try {
      await removeGroupConversationMember(
        activeConversation.id,
        target.id,
        target.type
      )
      setMemberRemovalTarget(null)
      toast.success("已移出群聊成员")
    } catch (error) {
      toast.error(getErrorMessage(error, "移出群聊成员失败"))
    } finally {
      setMemberRemovalSaving(false)
    }
  }

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>群聊信息</SheetTitle>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-5">
          <div className="flex justify-center">
            <GroupConversationAvatarControl
              avatar={draftAvatar}
              canChangeAvatar={canManageGroup}
              groupId={
                draftAvatar === conversationAvatar
                  ? activeConversation.id
                  : undefined
              }
              name={conversationName}
              onClick={() => setAvatarPickerOpen(true)}
            />
          </div>

          <GroupConversationNameControl
            canChangeName={canManageGroup}
            name={conversationName}
            onSave={handleNameSave}
            saving={nameSaving}
          />

          <GroupConversationAnnouncementControl
            announcement={activeConversation.announcement ?? ""}
            canChange={canManageGroup}
            onEdit={openAnnouncementEditor}
          />

          <GroupConversationProjects
            availableProjects={projects}
            canManage={canManageGroup}
            conversationId={activeConversation.id}
            key={activeConversation.id}
            linkedProjects={activeConversation.projects ?? []}
            onConversationsChanged={async () => {
              await refreshConversations()
            }}
            onProjectsChanged={refreshProjects}
          />

          <div className="grid gap-2">
            <Label>群成员（{activeConversation.memberCount}）</Label>
            <div className="grid gap-1">
              {members.map((member) => (
                <GroupMemberItem
                  canRemove={
                    canManageGroup &&
                    (member.type !== "user" || member.id !== me.id) &&
                    member.role !== "owner" &&
                    !(
                      member.type === "app" &&
                      member.id === "00000000-0000-0000-0000-000000000001"
                    )
                  }
                  key={`${member.type}:${member.id}`}
                  member={member}
                  onRemove={() => setMemberRemovalTarget(member)}
                />
              ))}
              {members.length === 0 && (
                <div className="rounded-md border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                  暂无成员信息
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <Dialog
        open={avatarPickerOpen}
        onOpenChange={(open) => {
          if (!avatarSaving) {
            setAvatarPickerOpen(open)
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="flex w-[calc(100vw-2rem)] max-w-2xl flex-col gap-4 rounded-md border bg-background p-5 text-foreground shadow-lg ring-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <DialogTitle className="text-base font-medium">
                修改群头像
              </DialogTitle>
              <DialogDescription className="sr-only">
                上传并裁切一张图片作为群聊头像
              </DialogDescription>
            </div>
            <DialogClose asChild>
              <Button
                aria-label="关闭群头像选择"
                disabled={avatarSaving}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            </DialogClose>
          </div>
          <CustomAvatarPicker onSave={handleAvatarSave} saving={avatarSaving} />
        </DialogContent>
      </Dialog>
      <Dialog
        open={announcementEditorOpen}
        onOpenChange={(open) => {
          if (!announcementSaving) {
            setAnnouncementEditorOpen(open)
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogTitle>修改群公告</DialogTitle>
          <DialogDescription>
            群公告为纯文本，最多 200 个字符。清空内容即可移除公告。
          </DialogDescription>
          <div className="grid gap-2">
            <Label htmlFor="group-announcement-editor">群公告</Label>
            <Textarea
              aria-invalid={announcementDraftTooLong}
              className="min-h-32 resize-y"
              disabled={announcementSaving}
              id="group-announcement-editor"
              onChange={(event) => setAnnouncementDraft(event.target.value)}
              placeholder="输入群公告"
              value={announcementDraft}
            />
            <div
              className={
                announcementDraftTooLong
                  ? "text-right text-xs text-destructive"
                  : "text-right text-xs text-muted-foreground"
              }
            >
              {announcementDraftLength}/200
            </div>
          </div>
          <DialogFooter className="sm:justify-between">
            <Button
              disabled={announcementSaving || !activeConversation.announcement}
              onClick={() => setAnnouncementClearConfirmOpen(true)}
              type="button"
              variant="outline"
            >
              清空公告
            </Button>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button
                  disabled={announcementSaving}
                  type="button"
                  variant="outline"
                >
                  取消
                </Button>
              </DialogClose>
              <Button
                disabled={
                  announcementSaving ||
                  announcementDraftTooLong ||
                  normalizedAnnouncementDraft ===
                    (activeConversation.announcement ?? "").trim()
                }
                onClick={() =>
                  void handleAnnouncementSave(normalizedAnnouncementDraft)
                }
                type="button"
              >
                保存
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={announcementClearConfirmOpen}
        onOpenChange={(open) => {
          if (!announcementSaving) {
            setAnnouncementClearConfirmOpen(open)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认清空群公告</AlertDialogTitle>
            <AlertDialogDescription>
              确定要清空当前群公告吗？清空后，群聊页面将不再展示公告。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={announcementSaving}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={
                announcementSaving ||
                !canManageGroup ||
                !activeConversation.announcement
              }
              onClick={(event) => {
                event.preventDefault()
                void handleAnnouncementSave("")
              }}
              variant="destructive"
            >
              {announcementSaving && (
                <span className="mr-1 inline-flex">
                  <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                </span>
              )}
              清空公告
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <GroupAccessActions
        conversationId={activeConversation.id}
        role={currentMember?.role}
        isPublicGroup={isPublicGroup}
      />
      <AlertDialog
        open={memberRemovalTarget !== null}
        onOpenChange={(open) => {
          if (!memberRemovalSaving && !open) {
            setMemberRemovalTarget(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>移出群聊</AlertDialogTitle>
            <AlertDialogDescription>
              确定要将{" "}
              {memberRemovalTarget
                ? getMemberDisplayName(memberRemovalTarget)
                : "该成员"}{" "}
              移出群聊吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={memberRemovalSaving}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={memberRemovalSaving}
              onClick={(event) => {
                event.preventDefault()
                void handleRemoveMember()
              }}
              variant="destructive"
            >
              {memberRemovalSaving && (
                <span className="mr-1 inline-flex">
                  <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                </span>
              )}
              移出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
