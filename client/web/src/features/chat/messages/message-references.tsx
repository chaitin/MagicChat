import { MessagesSquare } from "@/components/icons"
import { getAvatarInitial } from "@/lib/avatar"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ProfileAvatarImage } from "@/features/profile/profile-avatar-image"
import type {
  ConversationPanelMessage,
  ConversationPanelReplyTarget,
} from "@/lib/conversation-panel-types"

export function MessageReplyReference({
  replyTo,
  disabled,
  onLocate,
}: {
  replyTo: ConversationPanelReplyTarget
  disabled: boolean
  onLocate: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label="定位被引用的原消息"
      title="点击定位原消息"
      onClick={(event) => {
        event.stopPropagation()
        if (!disabled) onLocate()
      }}
      className="mb-2 block w-full min-w-0 cursor-pointer border-l-2 border-foreground/20 pl-2 text-left text-xs hover:border-xgui-brand hover:bg-foreground/5 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:border-xgui-brand active:bg-foreground/5 disabled:pointer-events-none"
    >
      <span className="block truncate font-medium text-foreground/80">
        {replyTo.author}
      </span>
      <span className="line-clamp-2 text-muted-foreground">
        {replyTo.summary}
      </span>
    </button>
  )
}

export function TopicReplyPreview({
  onOpen,
  topic,
}: {
  onOpen?: () => void
  topic: NonNullable<ConversationPanelMessage["topic"]>
}) {
  const latestReplyTime = topic.recentReplies.at(-1)?.time ?? ""

  return (
    <div
      className="mt-3 w-120 max-w-full border-t border-foreground/10 pt-2"
      data-slot="topic-reply-preview"
    >
      {topic.recentReplies.length > 0 && (
        <>
          <button
            aria-label="查看话题最近回复"
            className="block w-full space-y-1.5 rounded-sm text-left transition-opacity outline-none hover:opacity-80 disabled:pointer-events-none"
            disabled={!onOpen}
            onClick={onOpen}
            type="button"
          >
            {topic.recentReplies.map((reply) => (
              <div className="flex min-w-0 items-center gap-2" key={reply.id}>
                <Avatar className="size-5 shrink-0 rounded-sm bg-background after:rounded-sm">
                  {reply.avatar && (
                    <ProfileAvatarImage
                      ownerId={reply.sender?.id}
                      ownerKind={reply.sender?.type}
                      alt={reply.author}
                      className="rounded-sm"
                      src={reply.avatar}
                    />
                  )}
                  <AvatarFallback className="rounded-sm text-[9px]">
                    {getAvatarInitial(reply.author)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 truncate text-xs">
                  <span className="font-medium text-foreground/90">
                    {reply.author}
                  </span>
                  <span className="text-muted-foreground">
                    ：{reply.summary}
                  </span>
                </div>
              </div>
            ))}
          </button>
          <div className="my-3 border-t border-foreground/10" />
        </>
      )}
      <div className="flex w-full items-center justify-between gap-3">
        <button
          className="inline-flex items-center gap-1.5 text-sm font-medium text-(--weui-link) disabled:pointer-events-none"
          disabled={!onOpen}
          onClick={onOpen}
          type="button"
        >
          <MessagesSquare className="size-4" />
          查看话题
        </button>
        {latestReplyTime && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {latestReplyTime}
          </span>
        )}
      </div>
    </div>
  )
}
