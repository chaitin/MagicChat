import { UIMessageCard } from "../ui-message"
import { MeetingMessageCard } from "@/features/rtc/meeting-message-card"
import { MessageMultiple02Icon } from "@hugeicons/core-free-icons"
import { useContext } from "react"
import { MentionContext, OpenProject, SdkBubbleTarget } from "./context"
import { projectIdFromCardURL } from "../../../../shared/message-link"
import { StickerImage } from "../sdk-conversation-tools"
import type {
  DesktopMessage,
  DesktopMessageBody,
  DesktopMessageChoiceState,
} from "../../../../shared/account-data"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { CollapsibleMessageContent } from "../collapsible-message-content"
import { MessageCopyMenu } from "../message-copy-menu"
import { ChartBody } from "./chart-body"
import { FileBody, ImageBody, VideoBody, VoiceBody } from "./media-body"
import { CardBody, ChoiceBody, LinkBody } from "./rich-body"
import { MarkdownBody, TextBody } from "./text-body"
import { formatDateTime } from "./utils"

export function MessageBodyContent({
  body,
  targetId,
  messageId,
  choice,
  uiChoice,
  uiAssets,
  showChoiceResponseCounts = false,
  onChoiceRespond,
  onReeditRevoked,
  flushMedia = false,
  flushInteractiveCard = false,
  collapseLongContent = false,
  initialExpanded = false,
  onExpand,
}: {
  body: DesktopMessageBody
  targetId: string
  messageId?: string
  choice?: DesktopMessageChoiceState
  uiChoice?: DesktopMessage["uiChoice"]
  uiAssets?: DesktopMessage["uiAssets"]
  showChoiceResponseCounts?: boolean
  onChoiceRespond?: (optionIds: string[]) => Promise<void>
  onReeditRevoked?: () => void
  flushMedia?: boolean
  flushInteractiveCard?: boolean
  collapseLongContent?: boolean
  initialExpanded?: boolean
  onExpand?: () => void
}) {
  const target = useContext(SdkBubbleTarget)
  const { currentUserId } = useContext(MentionContext)
  const openProject = useContext(OpenProject)
  switch (body.type) {
    case "ui":
      return (
        <UIMessageCard
          key={`${target?.targetId ?? targetId}/${target?.viewId ?? ""}/${currentUserId}/${messageId ?? ""}`}
          body={body}
          targetId={targetId}
          currentUserId={currentUserId}
          messageId={messageId}
          choice={uiChoice}
          canRespond={Boolean(onChoiceRespond)}
          onSubmitChoice={onChoiceRespond}
          scope={target ?? undefined}
          assets={uiAssets}
        />
      )
    case "sticker":
      return target ? <StickerImage target={target} id={body.stickerId} /> : <span>[表情]</span>
    case "text":
      return collapseLongContent ? (
        <CollapsibleMessageContent
          variant="text"
          initialExpanded={initialExpanded}
          onExpand={onExpand}
        >
          <TextBody content={body.content} />
        </CollapsibleMessageContent>
      ) : (
        <TextBody content={body.content} />
      )
    case "markdown":
      return collapseLongContent ? (
        <CollapsibleMessageContent
          variant="markdown"
          initialExpanded={initialExpanded}
          onExpand={onExpand}
        >
          <MarkdownBody content={body.content} />
        </CollapsibleMessageContent>
      ) : (
        <MarkdownBody content={body.content} />
      )
    case "image":
      return <ImageBody body={body} targetId={targetId} flush={flushMedia} />
    case "video":
      return <VideoBody body={body} targetId={targetId} flush={flushMedia} />
    case "file":
      return <FileBody body={body} />
    case "voice":
      return <VoiceBody body={body} targetId={targetId} />
    case "link":
      return <LinkBody title={body.title} url={body.url} flush={flushInteractiveCard} />
    case "card": {
      if (body.rtc) return <MeetingMessageCard reference={body.rtc} content={body.description} />
      const project = projectIdFromCardURL(body.url)
      return (
        <CardBody
          targetId={targetId}
          cardSource={target}
          onOpenProject={project && openProject ? () => openProject(project) : undefined}
          title={body.title}
          description={body.description}
          format={body.format}
          source={body.source}
          url={body.url}
        />
      )
    }
    case "chart":
      return <ChartBody body={body} />
    case "choice":
      return (
        <ChoiceBody
          body={body}
          messageId={messageId}
          choice={choice}
          showResponseCounts={showChoiceResponseCounts}
          onRespond={onChoiceRespond}
        />
      )
    case "forward_bundle":
      return <ForwardBundleBody body={body} targetId={targetId} flush={flushInteractiveCard} />
    case "system_event":
      return <span>{body.summary}</span>
    case "revoked":
      return onReeditRevoked ? (
        <button
          type="button"
          className="group/reedit grid cursor-pointer place-items-center rounded-sm p-0 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-xgui-link/40"
          aria-label="重新编辑"
          onClick={onReeditRevoked}
        >
          <span className="col-start-1 row-start-1 whitespace-nowrap transition-opacity group-hover/bubble:opacity-0 group-focus-visible/reedit:opacity-0">
            该消息已被撤回
          </span>
          <span className="col-start-1 row-start-1 whitespace-nowrap text-xgui-link opacity-0 transition-opacity group-hover/bubble:opacity-100 group-focus-visible/reedit:opacity-100">
            重新编辑
          </span>
        </button>
      ) : (
        <span className="text-muted-foreground">该消息已被撤回</span>
      )
    case "unsupported":
      return <span className="text-muted-foreground">{body.summary || "暂不支持查看该消息"}</span>
  }
}

function ForwardBundleBody({
  body,
  targetId,
  flush,
}: {
  body: Extract<DesktopMessageBody, { type: "forward_bundle" }>
  targetId: string
  flush: boolean
}) {
  const summary = forwardBundleSummary(body)
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex w-80 max-w-full cursor-pointer items-center gap-3 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
            flush && "px-3 py-2.5",
          )}
          aria-label={summary}
        >
          <HugeiconsIcon
            icon={MessageMultiple02Icon}
            className="size-7 shrink-0 text-foreground"
            strokeWidth={1.5}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate">聊天记录</span>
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
        className="grid max-h-[80vh] grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>聊天记录</DialogTitle>
        </DialogHeader>
        <ScrollArea
          className="min-h-0 rounded-md border select-text"
          viewportClassName="overscroll-contain [&>div]:block! [&>div]:w-full!"
        >
          <div className="px-4">
            {body.items.map((item, index) => (
              <div className="border-b py-4 last:border-b-0" key={`${item.sentAt}-${index}`}>
                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-medium text-foreground/80">{item.senderName}</span>
                  <span className="shrink-0">{formatDateTime(item.sentAt)}</span>
                </div>
                <MessageCopyMenu
                  body={item.body}
                  summary={item.summary}
                  targetId={targetId}
                  className={cn(
                    "w-fit max-w-full",
                    item.body.type !== "sticker" &&
                      "rounded-md bg-muted p-3 hover:bg-xgui-background-6 data-menu-open:bg-xgui-background-6",
                  )}
                >
                  <MessageBodyContent
                    body={item.body}
                    targetId={targetId}
                    uiAssets={item.uiAssets}
                    collapseLongContent={false}
                  />
                </MessageCopyMenu>
              </div>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}

function forwardBundleSummary(body: Extract<DesktopMessageBody, { type: "forward_bundle" }>) {
  const characters = Array.from(body.items[0]?.summary.trim() ?? "")
  const preview =
    characters.length <= 100 ? characters.join("") : `${characters.slice(0, 100).join("").trim()}…`
  return `[聊天记录] ${body.itemCount} 条 - ${preview || "消息"}`
}
