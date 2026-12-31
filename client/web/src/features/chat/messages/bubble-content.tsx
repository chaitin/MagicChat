import { UIMessageCard } from "@/components/ui-message"
import { cn } from "@/lib/utils"
import { MessageReactionChips } from "@/components/conversation/message-reactions"
import type { MessageBubbleProps } from "./message-equality"
import { MessageReplyReference, TopicReplyPreview } from "./message-references"
import { MessageChoiceBody } from "./choice-body"
import { MessageBodyRenderer } from "./message-body"
import { PendingImage } from "./pending-image"
export function BubbleContent({
  message,
  conversation,
  currentUserId,
  mentionLabelResolver,
  onLocateReply,
  onSetReaction,
  onOpenTopic,
  onRespondToChoice,
  onReeditRevoked,
  canReply = true,
  selectionMode = false,
  flushImageBubble,
}: Pick<
  MessageBubbleProps,
  | "message"
  | "conversation"
  | "currentUserId"
  | "mentionLabelResolver"
  | "onLocateReply"
  | "onSetReaction"
  | "onOpenTopic"
  | "onRespondToChoice"
  | "onReeditRevoked"
  | "canReply"
  | "selectionMode"
> & { flushImageBubble: boolean }) {
  const fromMe = message.role === "me"
  const showChoiceResponseCounts =
    conversation.type === "group" ||
    conversation.topic?.parentConversationType === "group"
  const canAddReaction = canReply && message.body.type !== "revoked"
  const roundVideoBottom = !(
    message.body.type === "video" &&
    (message.body.caption || message.reactions.length > 0 || message.topic)
  )
  return (
    <>
      {message.replyTo && (
        <MessageReplyReference
          replyTo={message.replyTo}
          disabled={selectionMode || !onLocateReply}
          onLocate={() => onLocateReply?.(message)}
        />
      )}
      {message.pendingImageId && message.body.type === "text" ? (
        <PendingImage
          localId={message.pendingImageId}
          fallback={message.body.content}
        />
      ) : message.body.type === "ui" ? (
        <UIMessageCard
          body={message.body}
          messageId={message.id}
          currentUserId={currentUserId}
          choice={message.uiChoice}
          canRespond={canReply && !selectionMode && Boolean(onRespondToChoice)}
          onSubmitChoice={
            onRespondToChoice
              ? (ids) => onRespondToChoice(message, ids)
              : undefined
          }
        />
      ) : message.body.type === "choice" ? (
        <MessageChoiceBody
          align={fromMe ? "end" : "start"}
          body={message.body}
          canRespond={canReply && !selectionMode && Boolean(onRespondToChoice)}
          choice={message.choice}
          currentUserId={currentUserId}
          mentionLabelResolver={mentionLabelResolver}
          messageId={message.id}
          onRespond={
            onRespondToChoice
              ? (optionIds) => onRespondToChoice(message, optionIds)
              : undefined
          }
          showResponseCounts={showChoiceResponseCounts}
        />
      ) : (
        <MessageBodyRenderer
          body={message.body}
          summary={message.summary}
          selectionMode={selectionMode}
          collapseLongContent={!selectionMode}
          currentUserId={currentUserId}
          flushImage={flushImageBubble}
          mentionLabelResolver={mentionLabelResolver}
          onReeditRevoked={
            fromMe && !selectionMode && onReeditRevoked
              ? () => onReeditRevoked(message)
              : undefined
          }
          roundVideoBottom={roundVideoBottom}
        />
      )}
      {!selectionMode && message.reactions.length > 0 && (
        <div className={cn("mt-2", flushImageBubble && "mx-2 mb-2")}>
          <MessageReactionChips
            align={fromMe ? "end" : "start"}
            canAdd={canAddReaction}
            conversationId={conversation.id}
            enabled={message.body.type !== "revoked"}
            expandBubble={
              message.body.type === "text" || message.body.type === "markdown"
            }
            messageId={message.id}
            onSetReaction={
              onSetReaction
                ? (text, reacted) => onSetReaction(message, text, reacted)
                : undefined
            }
            reactions={message.reactions}
          />
        </div>
      )}
      {message.topic && onOpenTopic && (
        <TopicReplyPreview
          onOpen={
            selectionMode
              ? undefined
              : () => onOpenTopic(message.topic!.conversationId)
          }
          topic={message.topic}
        />
      )}
    </>
  )
}
