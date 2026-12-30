import * as React from "react"
import { formatClientMessageBodySummary } from "@/lib/client-data-api"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import { MessageContentIcon } from "@/components/message-content-icon"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { MessageActionMenu } from "@/components/message-action-menu"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import {
  copyMessageToClipboard,
  getSelectedTextWithinElement,
} from "./message-copy"

export function ForwardBundleMessage({
  body,
  renderBody,
  mentionLabelResolver,
}: {
  body: Extract<ConversationPanelMessage["body"], { type: "forward_bundle" }>
  renderBody: (
    body: ConversationPanelMessage["body"],
    summary: string
  ) => React.ReactNode
  mentionLabelResolver: MentionLabelResolver
}) {
  const summary = formatClientMessageBodySummary(body)

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          aria-label={summary}
          className="flex w-80 max-w-full cursor-pointer items-center gap-3 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <MessageContentIcon
            kind="forward"
            className="size-7 shrink-0 text-foreground"
            strokeWidth={1.5}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate leading-6">聊天记录</span>
            <span
              className="block max-w-full truncate text-xs text-muted-foreground"
              title={summary}
            >
              {summary.replace(/^\[聊天记录\]\s*/, "")}
            </span>
          </span>
        </button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[80vh] grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>聊天记录</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain rounded-md border px-4">
          {body.items.map((item, index) => (
            <div
              className="border-b py-4 last:border-b-0"
              key={`${item.sentAt}-${index}`}
            >
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground/80">
                  {item.senderName}
                </span>
                <span className="shrink-0">
                  {formatForwardBundleItemTime(item.sentAt)}
                </span>
              </div>
              <ForwardBundleItemBody
                body={item.body}
                summary={item.summary}
                renderBody={renderBody}
                mentionLabelResolver={mentionLabelResolver}
              />
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ForwardBundleItemBody({
  body,
  summary,
  renderBody,
  mentionLabelResolver,
}: {
  body: ConversationPanelMessage["body"]
  summary: string
  renderBody: (
    body: ConversationPanelMessage["body"],
    summary: string
  ) => React.ReactNode
  mentionLabelResolver: MentionLabelResolver
}) {
  const elementRef = React.useRef<HTMLDivElement>(null)
  const selectedTextRef = React.useRef("")
  return (
    <MessageActionMenu
      onCopy={() => {
        const selected = selectedTextRef.current
        selectedTextRef.current = ""
        void copyMessageToClipboard(
          { body },
          selected,
          elementRef.current,
          mentionLabelResolver
        )
      }}
    >
      <div
        ref={elementRef}
        className={
          body.type === "sticker"
            ? "w-fit max-w-full"
            : "w-fit max-w-full rounded-md bg-muted p-3 hover:bg-foreground/5 data-[state=open]:bg-foreground/5"
        }
        data-forward-bundle-item-body
        onContextMenu={() => {
          selectedTextRef.current = getSelectedTextWithinElement(
            elementRef.current
          )
        }}
      >
        {renderBody(body, summary)}
      </div>
    </MessageActionMenu>
  )
}

function formatForwardBundleItemTime(sentAt: string) {
  const date = new Date(sentAt)
  if (Number.isNaN(date.getTime())) {
    return ""
  }
  const dateText = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
  }).format(date)
  const timeText = new Intl.DateTimeFormat("zh-CN", {
    timeStyle: "short",
  }).format(date)

  return `${dateText} ${timeText}`
}
