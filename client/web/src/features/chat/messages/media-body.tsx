import { cn } from "@/lib/utils"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import { getImageThumbnailFrame } from "@/lib/image-message-thumbnail"
import { MessageImage } from "@/components/message-image"
import { MessageMarkdown } from "@/components/message-markdown"
import { MessageVideo } from "@/components/message-video"
import type { ConversationPanelMessage } from "@/lib/conversation-panel-types"
import { TextMessageBody } from "./text-body"

function MediaCaption({
  body,
  currentUserId,
  flush,
  mentionLabelResolver,
}: {
  body: Extract<ConversationPanelMessage["body"], { type: "image" | "video" }>
  currentUserId: string
  flush: boolean
  mentionLabelResolver: MentionLabelResolver
}) {
  if (!body.caption) return null
  const Caption =
    body.captionType === "markdown" ? MessageMarkdown : TextMessageBody
  return (
    <div className={cn("min-w-0 pt-2", flush && "px-3 pb-3")}>
      <Caption
        content={body.caption}
        currentUserId={currentUserId}
        mentionLabelResolver={mentionLabelResolver}
      />
    </div>
  )
}

export function ImageMessageBody({
  body,
  currentUserId,
  flush,
  mentionLabelResolver,
}: {
  body: Extract<ConversationPanelMessage["body"], { type: "image" }>
  currentUserId: string
  flush: boolean
  mentionLabelResolver: MentionLabelResolver
}) {
  const thumbnailFrame = getImageThumbnailFrame(body)

  return (
    <div
      className="max-w-[65vw] min-w-0"
      data-slot="image-message-body"
      style={{ width: thumbnailFrame.width }}
    >
      <MessageImage image={body} />
      <MediaCaption
        body={body}
        currentUserId={currentUserId}
        flush={flush}
        mentionLabelResolver={mentionLabelResolver}
      />
    </div>
  )
}

export function VideoMessageBody({
  body,
  currentUserId,
  flush,
  mentionLabelResolver,
  roundedBottom,
}: {
  body: Extract<ConversationPanelMessage["body"], { type: "video" }>
  currentUserId: string
  flush: boolean
  mentionLabelResolver: MentionLabelResolver
  roundedBottom: boolean
}) {
  return (
    <div className="max-w-[65vw] min-w-0" data-slot="video-message-body">
      <MessageVideo roundedBottom={roundedBottom} video={body} />
      <MediaCaption
        body={body}
        currentUserId={currentUserId}
        flush={flush}
        mentionLabelResolver={mentionLabelResolver}
      />
    </div>
  )
}
