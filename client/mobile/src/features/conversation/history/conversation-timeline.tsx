import { Keyboard } from "react-native"
import { ContentState } from "@/components/feedback/content-state"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { MOBILE_PERF_ENABLED } from "@/diagnostics/mobile-perf"
import { SDKHistoryList } from "./history-list"

type ListProps = React.ComponentProps<typeof SDKHistoryList>
type TimelinePage = Pick<
  ListProps,
  | "messages"
  | "resolveMentionLabel"
  | "isLoading"
  | "error"
  | "olderError"
  | "isFetchingOlder"
  | "hasOlder"
  | "olderCursor"
  | "pagingWindow"
  | "onLoadOlder"
  | "onRetry"
> & { outbox: ListProps["optimisticMessages"] }

type TimelineProps = {
  loading: React.ReactElement
  page: TimelinePage
  position: {
    anchor: string
    id: string
    request: number
    showLatest: () => void
    locate: (id: string) => void
  }
  display: Pick<ListProps, "server" | "currentUserId" | "conversationId" | "selection"> & { active: boolean }
  media: {
    states: ListProps["resourceStates"]
    onImageWindowChange: ListProps["onImageWindowChange"]
    open: (fileId: string, messageId?: string) => void
    invalidate: (fileId: string) => void
  }
  events: {
    onVisible: (ids: ReadonlySet<string>) => void
    onRecord: (id: string) => void
    onReaction: (id: string, text: string) => void
    onLongPress: ListProps["onMessageLongPress"]
    dismissAccessory: () => void
    isComposerFocused?: () => boolean
    openEntity: (target: EntityReference) => void
    openTopic: (id: string) => void
  }
  // 不授予写能力时，不向列表传递任何写回调。复制、查看和定位不依赖这些命令。
  editing?: {
    canCreateTopic: boolean
    canAddReaction: boolean
    nativeSelection: boolean
    react?: ListProps["onSetReaction"]
    vote?: ListProps["onRespondChoice"]
    retry?: (clientMessageId: string) => void
    mention?: (target: EntityReference) => void
  }
}

export function ConversationTimeline({ loading, page, position, display, events, media, editing }: TimelineProps) {
  const { anchor, locate, showLatest } = position
  if (anchor && page.isLoading) return <ContentState loading message="正在定位消息" />
  if (page.isLoading && !page.error && !page.messages.length) return loading
  return (
    <SDKHistoryList
      messages={page.messages}
      resolveMentionLabel={page.resolveMentionLabel}
      isLoading={page.isLoading}
      error={page.error}
      olderError={page.olderError}
      isFetchingOlder={page.isFetchingOlder}
      hasOlder={page.hasOlder}
      olderCursor={page.olderCursor}
      pagingWindow={page.pagingWindow}
      onLoadOlder={page.onLoadOlder}
      onRetry={page.onRetry}
      compactRenderWindow
      avatarsActive={display.active}
      measureHistory={MOBILE_PERF_ENABLED && display.active && !anchor}
      key={anchor || "latest"}
      onReturnToLatest={anchor ? showLatest : undefined}
      isComposerFocused={anchor ? undefined : events.isComposerFocused}
      initialMessageId={position.id || undefined}
      focusRequestKey={position.request}
      selection={display.selection}
      readOnly={!editing}
      useTextActionSheet={!!editing && !editing.nativeSelection}
      allowMedia
      allowHistoryNavigation
      onOpenRecord={events.onRecord}
      onLocateReplyMessage={({ replyTo }) => {
        if (!replyTo) return
        Keyboard.dismiss()
        events.dismissAccessory()
        locate(replyTo.id)
      }}
      conversationId={display.conversationId}
      currentUserId={display.currentUserId}
      server={display.server}
      optimisticMessages={page.outbox}
      onVisibleMessageIdsChange={events.onVisible}
      onImageWindowChange={media.onImageWindowChange}
      resourceStates={media.states}
      canAddReaction={editing?.canAddReaction ?? false}
      onSetReaction={editing?.react}
      canCreateTopic={editing?.canCreateTopic ?? false}
      canRespondToChoice={!!editing?.vote}
      onRespondChoice={editing?.vote}
      onReactionUsers={(id, text) => {
        Keyboard.dismiss()
        events.onReaction(id, text)
      }}
      onRetryMessage={editing?.retry}
      onAvatarPress={events.openEntity}
      onAvatarLongPress={editing?.mention}
      onContentTouch={() => {
        events.dismissAccessory()
        Keyboard.dismiss()
      }}
      onMessageLongPress={events.onLongPress}
      onResourceError={media.invalidate}
      onResourcePress={media.open}
      onImagePress={media.open}
      onVideoPress={(video) => void media.open(video.fileId)}
      onVoiceResourcePress={media.open}
      onMentionPress={events.openEntity}
      onOpenTopic={events.openTopic}
    />
  )
}
