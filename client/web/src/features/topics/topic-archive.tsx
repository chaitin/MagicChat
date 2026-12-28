import * as React from "react"
import { Ellipsis, LoaderCircle, MessageSquareOff } from "@/components/icons"
import { toast } from "sonner"
import { useTopics } from "@/features/topics/use-topics"
import { type ClientTopicDetail } from "@/lib/client-data-api"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function TopicArchiveAction({
  conversationId,
}: {
  conversationId: string
}) {
  const { getConversation, refreshConversations, updateMessageTopic } =
    useClientData()
  const [detail, setDetail] = React.useState<
    (ClientTopicDetail & { permissionsRevision?: number }) | null
  >(null)
  const [saving, setSaving] = React.useState(false)
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const { getConversationTopic, archiveConversationTopic } = useTopics()
  const parentRevision = detail
    ? getConversation(detail.parentConversation.id)?.entityRevision
    : undefined

  React.useEffect(() => {
    let active = true
    void getConversationTopic(conversationId)
      .then((value) => {
        if (active) setDetail({ ...value, permissionsRevision: parentRevision })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [conversationId, parentRevision, getConversationTopic])

  if (
    !detail?.canArchive ||
    detail.permissionsRevision !== parentRevision ||
    getConversation(conversationId)?.topic?.archived
  ) {
    return null
  }

  async function archive() {
    const currentDetail = detail
    if (!currentDetail) return
    setSaving(true)
    try {
      await archiveConversationTopic(conversationId)
      updateMessageTopic?.(
        currentDetail.parentConversation.id,
        currentDetail.sourceMessage.id,
        { archived: true, conversationId }
      )
      setDetail({
        ...currentDetail,
        canArchive: false,
        canParticipate: false,
      })
      setConfirmOpen(false)
      toast.success("话题已关闭")
      void refreshConversations().catch(() => undefined)
    } catch (error) {
      toast.error(getClientDataErrorMessage(error, "关闭话题失败"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <TopicArchiveMenu
        disabled={saving}
        onSelect={() => setConfirmOpen(true)}
      />
      <TopicArchiveConfirmDialog
        onConfirm={() => void archive()}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
        saving={saving}
      />
    </>
  )
}

export function TopicArchiveMenu({
  disabled,
  onSelect,
}: {
  disabled: boolean
  onSelect: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="更多操作"
          disabled={disabled}
          size="icon-sm"
          title="更多操作"
          type="button"
          variant="ghost"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuItem
          disabled={disabled}
          onSelect={onSelect}
          variant="destructive"
        >
          <MessageSquareOff />
          关闭讨论
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function TopicArchiveConfirmDialog({
  onConfirm,
  onOpenChange,
  open,
  saving,
}: {
  onConfirm: () => void
  onOpenChange: (open: boolean) => void
  open: boolean
  saving: boolean
}) {
  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!saving) onOpenChange(nextOpen)
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认关闭讨论</AlertDialogTitle>
          <AlertDialogDescription>
            关闭后仍可查看话题，但无法继续发言，其他人也无法再参与。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={saving}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
            variant="destructive"
          >
            {saving && <LoaderCircle className="size-4 animate-spin" />}
            确认关闭
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
