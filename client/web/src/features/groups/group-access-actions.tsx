import { useState } from "react"
import { Globe, Lock, LogOut, Trash } from "@/components/icons"
import { toast } from "sonner"
import type { ClientConversationMember } from "@/lib/client-data-api"
import { useClientData } from "@/lib/client-data-context"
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
import { SheetFooter } from "@/components/ui/sheet"
import { getErrorMessage } from "./group-error"

export function GroupAccessActions({
  conversationId,
  role,
  isPublicGroup,
}: {
  conversationId: string
  role?: ClientConversationMember["role"]
  isPublicGroup: boolean
}) {
  const {
    leaveGroupConversation,
    dissolveGroupConversation,
    setGroupConversationPublic,
    setGroupConversationPrivate,
  } = useClientData()
  const [dissolveConfirmOpen, setDissolveConfirmOpen] = useState(false)
  const [dissolveSaving, setDissolveSaving] = useState(false)
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false)
  const [leaveSaving, setLeaveSaving] = useState(false)
  const [visibilitySaving, setVisibilitySaving] = useState(false)
  const [visibilityTarget, setVisibilityTarget] = useState<
    "private" | "public" | null
  >(null)
  const canLeaveGroup = Boolean(role && role !== "owner")
  const canDissolveGroup = role === "owner"
  const canChangeVisibility = role === "owner"
  async function handleLeaveGroup() {
    if (!canLeaveGroup || leaveSaving) {
      return
    }

    setLeaveSaving(true)
    try {
      await leaveGroupConversation(conversationId)
      setLeaveConfirmOpen(false)
      toast.success("已退出群聊")
    } catch (error) {
      toast.error(getErrorMessage(error, "退出群聊失败"))
    } finally {
      setLeaveSaving(false)
    }
  }

  async function handleDissolveGroup() {
    if (!canDissolveGroup || dissolveSaving) {
      return
    }

    setDissolveSaving(true)
    try {
      await dissolveGroupConversation(conversationId)
      setDissolveConfirmOpen(false)
      toast.success("已解散群聊")
    } catch (error) {
      toast.error(getErrorMessage(error, "解散群聊失败"))
    } finally {
      setDissolveSaving(false)
    }
  }

  async function handleVisibilityChange(target: "private" | "public") {
    if (!canChangeVisibility || visibilitySaving) {
      return
    }

    setVisibilitySaving(true)
    try {
      if (target === "public") {
        await setGroupConversationPublic(conversationId)
        toast.success("已设置为公开群")
      } else {
        await setGroupConversationPrivate(conversationId)
        toast.success("已取消公开群")
      }
      setVisibilityTarget(null)
    } catch (error) {
      toast.error(getErrorMessage(error, "更新群公开状态失败"))
    } finally {
      setVisibilitySaving(false)
    }
  }

  return (
    <>
      <SheetFooter className="border-t">
        {canChangeVisibility && (
          <Button
            disabled={visibilitySaving}
            onClick={() =>
              setVisibilityTarget(isPublicGroup ? "private" : "public")
            }
            type="button"
            variant="outline"
          >
            {isPublicGroup ? (
              <Lock aria-hidden="true" className="size-4" />
            ) : (
              <Globe aria-hidden="true" className="size-4" />
            )}
            {isPublicGroup ? "取消公开群" : "设置为公开群"}
          </Button>
        )}
        {canLeaveGroup && (
          <Button
            disabled={leaveSaving}
            onClick={() => setLeaveConfirmOpen(true)}
            type="button"
            variant="destructive"
          >
            <LogOut aria-hidden="true" className="size-4" />
            退出群聊
          </Button>
        )}
        {canDissolveGroup && (
          <Button
            disabled={dissolveSaving}
            onClick={() => setDissolveConfirmOpen(true)}
            type="button"
            variant="destructive"
          >
            <Trash aria-hidden="true" className="size-4" />
            解散群聊
          </Button>
        )}
      </SheetFooter>
      <AlertDialog
        open={leaveConfirmOpen}
        onOpenChange={(open) => {
          if (!leaveSaving) {
            setLeaveConfirmOpen(open)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认退出群聊</AlertDialogTitle>
            <AlertDialogDescription>
              退出后将无法继续查看和发送该群聊消息。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={leaveSaving}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={leaveSaving || !canLeaveGroup}
              onClick={(event) => {
                event.preventDefault()
                void handleLeaveGroup()
              }}
              variant="destructive"
            >
              {leaveSaving && (
                <span className="mr-1 inline-flex">
                  <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                </span>
              )}
              退出群聊
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={dissolveConfirmOpen}
        onOpenChange={(open) => {
          if (!dissolveSaving) {
            setDissolveConfirmOpen(open)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认解散群聊</AlertDialogTitle>
            <AlertDialogDescription>
              解散后所有成员都无法继续查看和发送该群聊消息。此操作不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={dissolveSaving}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={dissolveSaving || !canDissolveGroup}
              onClick={(event) => {
                event.preventDefault()
                void handleDissolveGroup()
              }}
              variant="destructive"
            >
              {dissolveSaving && (
                <span className="mr-1 inline-flex">
                  <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                </span>
              )}
              解散群聊
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={visibilityTarget !== null}
        onOpenChange={(open) => {
          if (!visibilitySaving && !open) {
            setVisibilityTarget(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {visibilityTarget === "private" ? "取消公开群" : "设置为公开群"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {visibilityTarget === "private"
                ? "取消公开后，未加入的用户将不能再从通讯录加入这个群。"
                : "公开以后任何用户都可以加入这个群。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={visibilitySaving}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={visibilitySaving}
              onClick={(event) => {
                event.preventDefault()
                if (visibilityTarget) {
                  void handleVisibilityChange(visibilityTarget)
                }
              }}
            >
              {visibilitySaving && (
                <span className="mr-1 inline-flex">
                  <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                </span>
              )}
              确定
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
