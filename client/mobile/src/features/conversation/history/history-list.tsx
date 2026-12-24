import { memo, useLayoutEffect, useMemo, useRef } from "react"
import { MessageList } from "@/features/conversation/messages/message-list"

const MemoizedHistoryList = memo(MessageList)

// 传给记忆化气泡的事件保持稳定，点击时才取本次提交的动作。不能让旧闭包沿用上一轮发送权限。
export function SDKHistoryList(props: React.ComponentProps<typeof MessageList>) {
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  }, [props])
  const events = useMemo(
    () =>
      ({
        onContentTouch: () => latest.current.onContentTouch(),
        onLoadOlder: () => latest.current.onLoadOlder(),
        onRetry: () => latest.current.onRetry(),
        onReturnToLatest: () => latest.current.onReturnToLatest?.(),
        onAvatarPress: (target) => latest.current.onAvatarPress(target),
        onAvatarLongPress: (target) => latest.current.onAvatarLongPress?.(target),
        onMentionPress: (target) => latest.current.onMentionPress(target),
        onMessageLongPress: (message) => latest.current.onMessageLongPress(message),
        onLocateReplyMessage: (message) => latest.current.onLocateReplyMessage?.(message),
        onOpenRecord: (id) => latest.current.onOpenRecord?.(id),
        onOpenTopic: (id) => latest.current.onOpenTopic(id),
        onReactionUsers: (id, text) => latest.current.onReactionUsers?.(id, text),
        onRespondChoice: async (id, options) => latest.current.onRespondChoice?.(id, options),
        onSetReaction: async (id, text, reacted) => latest.current.onSetReaction?.(id, text, reacted),
        onRetryMessage: (id) => latest.current.onRetryMessage?.(id),
        onResourcePress: (id) => latest.current.onResourcePress(id),
        onImagePress: (fileId, id) => latest.current.onImagePress(fileId, id),
        onVoiceResourcePress: (id) => latest.current.onVoiceResourcePress(id),
        onVideoPress: (video) => latest.current.onVideoPress(video),
      }) satisfies Partial<typeof props>,
    [],
  )
  return (
    <MemoizedHistoryList
      {...props}
      {...events}
      onReturnToLatest={props.onReturnToLatest && events.onReturnToLatest}
      onAvatarLongPress={props.onAvatarLongPress && events.onAvatarLongPress}
      onOpenRecord={props.onOpenRecord && events.onOpenRecord}
      onRetryMessage={props.onRetryMessage && events.onRetryMessage}
      onRespondChoice={props.onRespondChoice && events.onRespondChoice}
      onSetReaction={props.onSetReaction && events.onSetReaction}
      onReactionUsers={props.onReactionUsers && events.onReactionUsers}
      onLocateReplyMessage={props.onLocateReplyMessage && events.onLocateReplyMessage}
    />
  )
}
