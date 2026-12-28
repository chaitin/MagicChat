import { useContext, useRef, useState, type ReactNode, type RefObject } from "react"
import { Heart } from "lucide-react"
import {
  ArrowTurnForwardIcon,
  Copy01Icon,
  ListIcon,
  MessageMultiple02Icon,
  ReplyIcon,
  Undo02Icon,
} from "@hugeicons/core-free-icons"
import type { DesktopMessageBody } from "../../../shared/account-data"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { resolveMessageBodyCopyPayload } from "./message-copy"
import { SdkBubbleTarget } from "./message-bodies/context"
import { Attachment, mediaRequest, SdkAttachmentContext } from "./sdk-attachment"

type MessageActionMenuProps = {
  body: DesktopMessageBody
  summary: string
  targetId: string
  canFavoriteSticker?: boolean
  onReply?: () => void
  onReplyCloseFocus?: () => void
  onForward?: () => void
  onMultiSelect?: () => void
  onCreateTopic?: () => void
  onRevoke?: () => void | Promise<void>
}

type CopyMenuProps = MessageActionMenuProps & {
  className?: string
  menuTriggerRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

export function MessageCopyMenu(props: CopyMenuProps) {
  const target = useContext(SdkBubbleTarget)
  const { body } = props
  if (target && "fileId" in body) {
    const item = { key: body.fileId, kind: body.type, name: "name" in body ? body.name : "" }
    return (
      <Attachment key={item.key} item={item} scope={target}>
        <BubbleMenu {...props} />
      </Attachment>
    )
  }
  return <BubbleMenu {...props} />
}

function BubbleMenu({
  body,
  canFavoriteSticker = true,
  summary,
  targetId,
  className,
  menuTriggerRef,
  children,
  onReply,
  onReplyCloseFocus,
  onForward,
  onMultiSelect,
  onCreateTopic,
  onRevoke,
}: CopyMenuProps) {
  const attachment = useContext(SdkAttachmentContext)
  const internalTriggerRef = useRef<HTMLDivElement>(null)
  const triggerRef = menuTriggerRef ?? internalTriggerRef
  const selectedCopyTextRef = useRef("")
  const replySelectedRef = useRef(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const copyMessage = useMessageCopy(body, summary, targetId)

  function captureSelectedCopyText(event: React.MouseEvent) {
    const trigger = triggerRef.current
    if (!(event.target instanceof Node) || !trigger?.contains(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    selectedCopyTextRef.current = getSelectedTextWithinElement(trigger)
    event.stopPropagation()
  }

  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>
        <div
          ref={triggerRef}
          data-menu-open={menuOpen ? "" : undefined}
          className={cn("select-text", className)}
          onContextMenu={captureSelectedCopyText}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          if (!replySelectedRef.current) return
          event.preventDefault()
          replySelectedRef.current = false
          onReplyCloseFocus?.()
        }}
      >
        <MessageActionMenuItems
          kind="context"
          stickerId={body.type === "sticker" && canFavoriteSticker ? body.stickerId : undefined}
          onCopy={() => {
            const selectedText = selectedCopyTextRef.current
            selectedCopyTextRef.current = ""
            void copyMessage(selectedText)
          }}
          onCreateTopic={onCreateTopic}
          onReply={
            onReply
              ? () => {
                  replySelectedRef.current = true
                  onReply()
                }
              : undefined
          }
          onForward={onForward}
          onMultiSelect={onMultiSelect}
          onRevoke={onRevoke}
        />
        {attachment && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!!attachment.busy}
              onSelect={() => void attachment.action("save")}
            >
              另存为
            </ContextMenuItem>
            {(attachment.lease || attachment.busy === "acquire") && (
              <ContextMenuItem
                disabled={!!attachment.busy && attachment.busy !== "acquire"}
                onSelect={attachment.reset}
              >
                {attachment.busy === "acquire"
                  ? "取消下载"
                  : body.type === "file"
                    ? "释放文件"
                    : "收起"}
              </ContextMenuItem>
            )}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function MessageActionsDropdown({
  body,
  canFavoriteSticker = true,
  summary,
  targetId,
  selectionContainerRef,
  children,
  onReply,
  onReplyCloseFocus,
  onForward,
  onMultiSelect,
  onCreateTopic,
  onRevoke,
}: MessageActionMenuProps & {
  selectionContainerRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const selectedCopyTextRef = useRef("")
  const replySelectedRef = useRef(false)
  const copyMessage = useMessageCopy(body, summary, targetId)

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          selectedCopyTextRef.current = getSelectedTextWithinElement(selectionContainerRef.current)
        }
      }}
    >
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!replySelectedRef.current) return
          event.preventDefault()
          replySelectedRef.current = false
          onReplyCloseFocus?.()
        }}
      >
        <MessageActionMenuItems
          kind="dropdown"
          stickerId={body.type === "sticker" && canFavoriteSticker ? body.stickerId : undefined}
          onCopy={() => {
            const selectedText = selectedCopyTextRef.current
            selectedCopyTextRef.current = ""
            void copyMessage(selectedText)
          }}
          onCreateTopic={onCreateTopic}
          onReply={
            onReply
              ? () => {
                  replySelectedRef.current = true
                  onReply()
                }
              : undefined
          }
          onForward={onForward}
          onMultiSelect={onMultiSelect}
          onRevoke={onRevoke}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MessageActionMenuItems({
  kind,
  stickerId,
  onCopy,
  onCreateTopic,
  onReply,
  onForward,
  onMultiSelect,
  onRevoke,
}: {
  kind: "context" | "dropdown"
  stickerId?: string
  onCopy: () => void
  onCreateTopic?: () => void
  onReply?: () => void
  onForward?: () => void
  onMultiSelect?: () => void
  onRevoke?: () => void | Promise<void>
}) {
  const Item = kind === "context" ? ContextMenuItem : DropdownMenuItem
  const Separator = kind === "context" ? ContextMenuSeparator : DropdownMenuSeparator
  const target = useContext(SdkBubbleTarget)
  const { showToast } = useAnimatedToast()
  const tools = window.desktop?.chatTools
  async function favorite() {
    if (!target || !stickerId || !tools) return
    try {
      const result = await tools.stickerEdit({ ...target, action: "add", id: stickerId })
      if (!result.ok) {
        showToast({
          status: "error",
          title:
            result.error.code === "unconfirmed"
              ? "收藏结果未确认，请重新打开我的收藏核对"
              : result.error.message,
        })
        return
      }
      showToast({
        status: "success",
        title: result.data.syncPending ? "已收藏，请重新打开我的收藏核对" : "已添加到我的收藏",
      })
    } catch {
      showToast({ status: "error", title: "收藏结果未确认，请重新打开我的收藏核对" })
    }
  }
  return (
    <>
      <Item onSelect={onCopy}>
        <HugeiconsIcon icon={Copy01Icon} className="size-4" aria-hidden />
        复制
      </Item>
      {stickerId && target && tools && (
        <Item onSelect={() => void favorite()}>
          <Heart className="size-4" aria-hidden />
          收藏该表情
        </Item>
      )}
      {onReply && (
        <Item onSelect={onReply}>
          <HugeiconsIcon icon={ReplyIcon} className="size-4" aria-hidden />
          回复
        </Item>
      )}
      {onForward && (
        <Item onSelect={onForward}>
          <HugeiconsIcon icon={ArrowTurnForwardIcon} className="size-4" aria-hidden />
          转发
        </Item>
      )}
      {onMultiSelect && (
        <Item onSelect={onMultiSelect}>
          <HugeiconsIcon icon={ListIcon} className="size-4" aria-hidden />
          多选
        </Item>
      )}
      {onCreateTopic && (
        <Item onSelect={onCreateTopic}>
          <HugeiconsIcon icon={MessageMultiple02Icon} className="size-4" aria-hidden />
          创建话题
        </Item>
      )}
      {onRevoke && (
        <>
          <Separator />
          <Item variant="destructive" onSelect={() => void onRevoke()}>
            <HugeiconsIcon icon={Undo02Icon} className="size-4" aria-hidden />
            撤回
          </Item>
        </>
      )}
    </>
  )
}

function useMessageCopy(body: DesktopMessageBody, summary: string, targetId: string) {
  const target = useContext(SdkBubbleTarget)
  const { showToast } = useAnimatedToast()
  return async (selectedText: string) => {
    const payload = resolveMessageBodyCopyPayload(body, summary, selectedText)
    if (!payload || !window.desktop) {
      showToast({ status: "error", title: "没有可复制内容" })
      return
    }
    try {
      const result =
        payload.type === "image"
          ? target
            ? await window.desktop.sdkMedia!.copyImage(mediaRequest(target, payload.fileId))
            : await window.desktop.media.copyImage({
                targetId,
                fileId: payload.fileId,
                category: "image",
              })
          : await window.desktop.copyText(payload.text)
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
}

function getSelectedTextWithinElement(element: HTMLElement | null) {
  if (!element) return ""
  const selection = window.getSelection()
  const selectedText = selection?.toString() ?? ""
  if (!selection || selection.isCollapsed || !selectedText.trim()) return ""
  for (let index = 0; index < selection.rangeCount; index += 1) {
    try {
      if (selection.getRangeAt(index).intersectsNode(element)) return selectedText
    } catch {
      return ""
    }
  }
  return ""
}
