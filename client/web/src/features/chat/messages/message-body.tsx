import { UIMessageCard } from "@/components/ui-message"
import * as React from "react"
import { formatClientMessageBodySummary } from "@/lib/client-data-api"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import { MessageAttachment } from "@/components/message-attachment"
import { MessageLink } from "@/components/message-link"
import { MessageMarkdown } from "@/components/message-markdown"
import { MessageCard } from "@/components/message-card"
import { MessageRenderErrorBoundary } from "@/components/message-render-error-boundary"
import { MessageVoice } from "@/components/message-voice"
import { CollapsibleMessageContent } from "@/components/conversation/collapsible-message-content"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import { TextMessageBody } from "./text-body"
import { ImageMessageBody, VideoMessageBody } from "./media-body"
import { ForwardBundleMessage } from "./forward-bundle"
import { StickerImage } from "../stickers/sticker-image"
import { messageBodyUsesMentionLabels } from "./message-equality"

const MessageChart = React.lazy(async () => {
  const module = await import("@/components/message-chart")
  return { default: module.MessageChart }
})

type MessageBodyRendererProps = {
  body: ConversationPanelMessage["body"]
  summary?: string
  selectionMode?: boolean
  collapseLongContent?: boolean
  currentUserId: string
  flushImage?: boolean
  mentionLabelResolver: MentionLabelResolver
  onReeditRevoked?: () => void
  roundVideoBottom?: boolean
}

export const MessageBodyRenderer = React.memo(function MessageBodyRenderer({
  body,
  summary,
  selectionMode,
  collapseLongContent = false,
  currentUserId,
  flushImage = false,
  mentionLabelResolver,
  onReeditRevoked,
  roundVideoBottom = true,
}: MessageBodyRendererProps) {
  switch (body.type) {
    case "ui":
      return <UIMessageCard body={body} canRespond={false} />
    case "sticker":
      return (
        <StickerImage
          key={body.stickerId}
          stickerId={body.stickerId}
          name={summary?.replace(/^\[表情\]\s*/, "") || "表情"}
          disabled={selectionMode}
        />
      )
    case "file":
      return <MessageAttachment file={body} />
    case "image":
      return (
        <ImageMessageBody
          body={body}
          currentUserId={currentUserId}
          flush={flushImage}
          mentionLabelResolver={mentionLabelResolver}
        />
      )
    case "video":
      return (
        <VideoMessageBody
          body={body}
          currentUserId={currentUserId}
          flush={flushImage}
          mentionLabelResolver={mentionLabelResolver}
          roundedBottom={roundVideoBottom}
        />
      )
    case "voice":
      return <MessageVoice voice={body} />
    case "link":
      return <MessageLink link={body} />
    case "card":
      return <MessageCard card={body} />
    case "chart":
      return (
        <MessageRenderErrorBoundary
          fallback={
            <span className="text-muted-foreground">暂不支持查看该消息</span>
          }
          resetKey={body}
        >
          <React.Suspense
            fallback={
              <div className="h-64 w-120 max-w-full animate-pulse rounded-sm bg-foreground/5" />
            }
          >
            <MessageChart chart={body} />
          </React.Suspense>
        </MessageRenderErrorBoundary>
      )
    case "markdown":
      return (
        <CollapsibleMessageContent
          enabled={collapseLongContent}
          variant="markdown"
        >
          <MessageMarkdown
            content={body.content}
            currentUserId={currentUserId}
            mentionLabelResolver={mentionLabelResolver}
          />
        </CollapsibleMessageContent>
      )
    case "choice":
      return body.contentType === "markdown" ? (
        <MessageMarkdown
          content={body.content}
          currentUserId={currentUserId}
          mentionLabelResolver={mentionLabelResolver}
        />
      ) : (
        <TextMessageBody
          content={body.content}
          currentUserId={currentUserId}
          mentionLabelResolver={mentionLabelResolver}
        />
      )
    case "text":
      return (
        <CollapsibleMessageContent enabled={collapseLongContent} variant="text">
          <TextMessageBody
            content={body.content}
            currentUserId={currentUserId}
            mentionLabelResolver={mentionLabelResolver}
          />
        </CollapsibleMessageContent>
      )
    case "forward_bundle":
      return (
        <ForwardBundleMessage
          body={body}
          renderBody={(item, itemSummary) => (
            <MessageBodyRenderer
              body={item}
              summary={itemSummary}
              currentUserId={currentUserId}
              mentionLabelResolver={mentionLabelResolver}
            />
          )}
          mentionLabelResolver={mentionLabelResolver}
        />
      )
    case "revoked":
      return body.editableBody && onReeditRevoked ? (
        <span className="text-muted-foreground">
          <button
            className="cursor-pointer p-0 font-medium text-(--weui-link) transition-colors hover:text-(--weui-link) focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-(--weui-link)/40 focus-visible:outline-none"
            onClick={onReeditRevoked}
            type="button"
          >
            重新编辑
          </button>
          已撤回的消息
        </span>
      ) : (
        <span className="text-muted-foreground">该消息已被撤回</span>
      )
    case "unsupported":
      return (
        <span className="text-muted-foreground">
          {body.summary || "暂不支持查看该消息"}
        </span>
      )
    case "system_event":
      return <span>{formatClientMessageBodySummary(body)}</span>
  }
}, areMessageBodyRendererPropsEqual)

function areMessageBodyRendererPropsEqual(
  previous: MessageBodyRendererProps,
  next: MessageBodyRendererProps
) {
  return (
    previous.body === next.body &&
    previous.summary === next.summary &&
    previous.selectionMode === next.selectionMode &&
    previous.collapseLongContent === next.collapseLongContent &&
    previous.currentUserId === next.currentUserId &&
    previous.flushImage === next.flushImage &&
    previous.onReeditRevoked === next.onReeditRevoked &&
    (previous.mentionLabelResolver === next.mentionLabelResolver ||
      !messageBodyUsesMentionLabels(next.body))
  )
}
