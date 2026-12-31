import ArrowDown02Icon from "@hugeicons/core-free-icons/dist/esm/ArrowDown02Icon"
import CheckIcon from "@hugeicons/core-free-icons/dist/esm/CheckIcon"
import CircleIcon from "@hugeicons/core-free-icons/dist/esm/CircleIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import type { ImageRef } from "expo-image"
import type { OptimisticMessage } from "@/features/conversation/optimistic-message-model"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  AppState,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  View,
  type FlatListProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from "react-native"
import { Text } from "@/components/mi-sans-text"
import { measureMobilePerf, recordMobilePerf, startHistoryTiming } from "@/diagnostics/mobile-perf"

import { ContentState } from "@/components/feedback/content-state"
import { ChatAvatarViewport } from "@/components/avatar/avatar-source"
import { createAvatarViewport } from "@/components/avatar/avatar-viewport"
import { AppButton } from "@/components/forms/app-button"
import { MessageBubble } from "@/features/conversation/messages/message-bubble"
import { createMessageListBuilder, type MessageListItem } from "./message-list-items"
import { createImageWindow } from "./image-window"
import { useMessageHistoryPagination } from "./use-message-history-pagination"
import type { EntityReference } from "@/domain/entities/entity-profile"
import type {
  MessageMentionLabelResolver,
  PresentedMessage,
} from "@/domain/messages/message-presenter"
import {
  formatClientMessageBodySummary,
  formatMessageTimeMarker,
  getMessageImageResourceIds,
} from "@/domain/messages/message-presenter"
import type { ServerTarget } from "@/core/server-target"
import type { ClientVideoMessageBody } from "@/core/models"
import type { ResourceLoadState } from "@/core/resource-models"
import { XGUIButton, XGUILoadmore, useXGUITheme } from "@/xgui"

const noResources: ReadonlyMap<string, ResourceLoadState> = new Map()

const ImageWindowContext = createContext<ReturnType<typeof createImageWindow> | null>(null)
type CellProps = React.ComponentProps<NonNullable<FlatListProps<MessageListItem>["CellRendererComponent"]>>

function MessageCell({ item, style, children, onLayout, onFocusCapture }: CellProps) {
  const images = useContext(ImageWindowContext)
  const message = item.type === "message" ? item.message : undefined
  const resourceKey = message ? getMessageImageResourceIds(message.body).join("\0") : ""
  const fileIds = useMemo(() => resourceKey ? resourceKey.split("\0") : [], [resourceKey])
  const id = message?.id
  const measured = useRef<{ y: number; height: number } | null>(null)
  useLayoutEffect(() => {
    if (!images || !id || !fileIds.length) return
    if (measured.current) images.measure(id, { ...measured.current, fileIds })
    return () => images.remove(id)
  }, [images, id, fileIds])

  // 保留 FlatList 自己的倒序样式、测量与焦点回调，不在气泡内测量相对坐标。
  const bindings = { style, onFocusCapture, onLayout }
  if (images && id && fileIds.length) {
    bindings.onLayout = (event) => {
      onLayout?.(event)
      const { y, height } = event.nativeEvent.layout
      measured.current = { y, height }
      images.measure(id, { fileIds, y, height })
    }
  }
  return <View {...bindings}>{children}</View>
}

export function MessageList({
  avatarsActive = true,
  compactRenderWindow = false,
  measureHistory = false,
  readOnly = false,
  useTextActionSheet = false,
  allowMedia = false,
  allowHistoryNavigation = false,
  pagingWindow,
  onReturnToLatest,
  selection,
  onVisibleMessageIdsChange,
  onImageWindowChange,
  canAddReaction,
  canCreateTopic,
  canRespondToChoice,
  conversationId,
  currentUserId,
  error,
  hasOlder,
  olderCursor,
  olderError,
  initialMessageId,
  focusRequestKey = 0,
  isComposerFocused,
  isFetchingOlder,
  isLoading,
  messages,
  onAvatarPress,
  onAvatarLongPress,
  onContentTouch,
  onImagePress,
  onLoadOlder,
  onMessageLongPress,
  onLocateReplyMessage,
  onOpenRecord,
  onRetry,
  onRetryMessage,
  optimisticMessages,
  onResourceError,
  onResourcePress,
  onRespondChoice,
  onSetReaction,
  onReactionUsers,
  onVoiceResourcePress,
  onVideoPress,
  onMentionPress,
  onOpenTopic,
  resolveMentionLabel,
  resourceStates,
  server,
}: {
  readOnly?: boolean
  avatarsActive?: boolean
  measureHistory?: boolean
  compactRenderWindow?: boolean
  useTextActionSheet?: boolean
  allowMedia?: boolean
  allowHistoryNavigation?: boolean
  pagingWindow?: { more: boolean; loading: boolean; failed: boolean; gap?: boolean; onNewer: () => void }
  onReturnToLatest?: () => void
  selection?: {
    eligible: ReadonlySet<string>
    selected: ReadonlySet<string>
    toggle: (id: string) => void
  }
  onVisibleMessageIdsChange?: (ids: ReadonlySet<string>) => void
  onImageWindowChange?: (fileIds: ReadonlySet<string>) => void
  canAddReaction: boolean
  canCreateTopic: boolean
  canRespondToChoice: boolean
  conversationId: string
  currentUserId: string
  error: Error | null
  hasOlder: boolean
  olderCursor: number | undefined
  olderError: Error | null
  initialMessageId?: string
  focusRequestKey?: number
  isComposerFocused?: () => boolean
  isFetchingOlder: boolean
  isLoading: boolean
  messages: PresentedMessage[]
  optimisticMessages: (Pick<OptimisticMessage, "message" | "status"> & { imagePreview?: ImageRef })[]
  onAvatarLongPress?: (sender: EntityReference) => void
  onAvatarPress: (sender: EntityReference) => void
  onContentTouch: () => void
  onImagePress: (fileId: string, messageId: string) => void
  onLoadOlder: () => void
  onMessageLongPress: (message: PresentedMessage) => void
  onLocateReplyMessage?: (message: PresentedMessage) => void
  onOpenRecord?: (messageId: string) => void
  onRetry: () => void
  onRetryMessage?: (clientMessageId: string) => void
  onResourceError: (fileId: string) => void
  onResourcePress: (fileId: string) => void
  onRespondChoice?: (messageId: string, optionIds: string[]) => Promise<void>
  onSetReaction?: (
    messageId: string,
    text: string,
    reacted: boolean
  ) => Promise<void>
  onReactionUsers?: (id: string, text: string) => void
  onVoiceResourcePress: (fileId: string) => void
  onVideoPress: (video: ClientVideoMessageBody) => void
  onMentionPress: (target: EntityReference) => void
  onOpenTopic: (conversationId: string) => void
  resolveMentionLabel: MessageMentionLabelResolver
  resourceStates: ReadonlyMap<string, ResourceLoadState>
  server: ServerTarget
}) {
  const { colors } = useXGUITheme()
  const listStyle = useMemo(
    () => [styles.list, { backgroundColor: colors.background0 }],
    [colors.background0]
  )
  const buildMessageListItems = useMemo(() => createMessageListBuilder(compactRenderWindow), [compactRenderWindow])
  const listItems = useMemo(
    () => measureMobilePerf("conversation.build_items_ms", () => buildMessageListItems(messages)),
    [buildMessageListItems, messages]
  )
  useEffect(() => {
    recordMobilePerf("conversation.list_commit")
  })
  const optimisticById = useMemo(
    () => new Map(optimisticMessages.map((item) => [item.message.id, item] as const)),
    [optimisticMessages]
  )
  const listRef = useRef<FlatList<MessageListItem>>(null)
  const images = useMemo(() => onImageWindowChange ? createImageWindow(onImageWindowChange) : null, [onImageWindowChange])
  const nearBottomRef = useRef(true)
  const atLatestRef = useRef(true)
  const initializedMessagesRef = useRef(false)
  const previousConversationIdRef = useRef("")
  const previousNewestMessageIdRef = useRef<string | null>(null)
  const previousMessagesLengthRef = useRef(0)
  const pendingScrollRef = useRef<PendingScroll>(null)
  const focusedMessageIdRef = useRef("")
  const pendingFocusedMessageIdRef = useRef("")
  const targetScrollRetriesRef = useRef(0)
  const requestedTargetIndexRef = useRef(-1)
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const visibleMessageIdsRef = useRef(new Set<string>())
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [avatars] = useState(createAvatarViewport)
  const [highlightedMessageId, setHighlightedMessageId] = useState("")
  const completeMessageFocus = useCallback((messageId: string) => {
    pendingFocusedMessageIdRef.current = ""
    focusedMessageIdRef.current = messageId
    setHighlightedMessageId(messageId)
    clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = setTimeout(() => setHighlightedMessageId(""), 2_000)
  }, [])
  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<MessageListItem>[] }) => {
      const visible = new Set<string>()
      for (const token of viewableItems) {
        if (token.isViewable && token.item.type === "message") visible.add(token.item.message.id)
      }
      visibleMessageIdsRef.current = visible
      onVisibleMessageIdsChange?.(visible)
      const pendingMessageId = pendingFocusedMessageIdRef.current
      if (pendingMessageId && visible.has(pendingMessageId)) completeMessageFocus(pendingMessageId)
    },
    [completeMessageFocus, onVisibleMessageIdsChange]
  )

  // FlatList 要求回调对引用固定；已读与定位仍按 50%，头像只要消息与视口相交就取。
  const reportVisible = useRef(handleViewableItemsChanged)
  useLayoutEffect(() => { reportVisible.current = handleViewableItemsChanged }, [handleViewableItemsChanged])
  const [viewabilityPairs] = useState(() => [
    {
      viewabilityConfig: { itemVisiblePercentThreshold: 50 },
      onViewableItemsChanged: (info: { viewableItems: ViewToken<MessageListItem>[] }) => reportVisible.current(info),
    },
    {
      viewabilityConfig: { viewAreaCoveragePercentThreshold: 0 },
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken<MessageListItem>[] }) => {
        const ids = new Set<string>()
        for (const { isViewable, item } of viewableItems) {
          if (isViewable && item.type === "message" && item.message.role !== "system" && item.message.sender)
            ids.add(item.message.id)
        }
        avatars.update(ids)
      },
    },
  ])
  const hasMessages = messages.length > 0
  useLayoutEffect(() => {
    if (!hasMessages) avatars.update(new Set())
    if (!avatarsActive || !hasMessages) return
    avatars.setActive(AppState.currentState === "active")
    const listener = AppState.addEventListener("change", state => avatars.setActive(state === "active"))
    return () => {
      listener.remove()
      avatars.setActive(false)
    }
  }, [avatars, avatarsActive, hasMessages])
  const [pendingNewMessageCount, setPendingNewMessageCount] = useState(0)

  useEffect(() => {
    if (previousConversationIdRef.current !== conversationId) {
      previousConversationIdRef.current = conversationId
      previousNewestMessageIdRef.current = null
      previousMessagesLengthRef.current = 0
      initializedMessagesRef.current = false
      nearBottomRef.current = true
      atLatestRef.current = true
      pendingScrollRef.current = null
      focusedMessageIdRef.current = ""
      pendingFocusedMessageIdRef.current = ""
      targetScrollRetriesRef.current = 0
      clearTimeout(highlightTimerRef.current)
      setHighlightedMessageId("")
      setPendingNewMessageCount(0)
    }

    if (!initializedMessagesRef.current) {
      if (!isLoading) {
        initializedMessagesRef.current = true
        previousNewestMessageIdRef.current = messages[0]?.id ?? null
        previousMessagesLengthRef.current = messages.length
        if (messages.length > 0 && !initialMessageId) {
          scheduleScrollToLatest(listRef, pendingScrollRef, false)
        }
      }
      return
    }

    const newestMessageId = messages[0]?.id ?? null
    const previousNewestMessageId = previousNewestMessageIdRef.current
    if (!pagingWindow && newestMessageId && newestMessageId !== previousNewestMessageId) {
      const newMessages = getNewMessages(
        messages,
        previousNewestMessageId,
        previousMessagesLengthRef.current
      )

      if (newMessages.length > 0) {
        if (nearBottomRef.current) {
          scheduleScrollToLatest(listRef, pendingScrollRef, true)
          setPendingNewMessageCount(0)
        } else {
          setPendingNewMessageCount(
            (currentCount) => currentCount + newMessages.length
          )
        }
      }
    }

    previousNewestMessageIdRef.current = newestMessageId
    previousMessagesLengthRef.current = messages.length
  }, [conversationId, initialMessageId, isLoading, messages, pagingWindow])

  useEffect(() => {
    focusedMessageIdRef.current = ""
    pendingFocusedMessageIdRef.current = ""
    requestedTargetIndexRef.current = -1
    clearTimeout(scrollRetryTimerRef.current)
    clearTimeout(highlightTimerRef.current)
    if (initialMessageId) {
      nearBottomRef.current = false
      atLatestRef.current = false
      pendingScrollRef.current = null
    }
  }, [initialMessageId, focusRequestKey])

  useEffect(() => {
    if (!initialMessageId || focusedMessageIdRef.current === initialMessageId) {
      return
    }
    const targetIndex = listItems.findIndex(
      (item) => item.type === "message" && item.message.id === initialMessageId
    )
    if (targetIndex < 0) return
    pendingFocusedMessageIdRef.current = initialMessageId
    requestedTargetIndexRef.current = targetIndex
    targetScrollRetriesRef.current = 0
    const frame = requestAnimationFrame(() => {
      if (pendingFocusedMessageIdRef.current !== initialMessageId) return
      listRef.current?.scrollToIndex({
        animated: false,
        index: targetIndex,
        viewPosition: 0.5,
      })
      if (visibleMessageIdsRef.current.has(initialMessageId)) completeMessageFocus(initialMessageId)
    })
    return () => cancelAnimationFrame(frame)
  }, [completeMessageFocus, focusRequestKey, initialMessageId, listItems])

  useEffect(
    () => () => {
      clearTimeout(highlightTimerRef.current)
      clearTimeout(scrollRetryTimerRef.current)
    },
    []
  )

  const pageTimer = useRef<ReturnType<typeof startHistoryTiming>>(undefined)
  useEffect(() => {
    if (!pageTimer.current) return
    if (!measureHistory || error || olderError || isLoading) pageTimer.current = undefined
    else if (!isFetchingOlder) {
      pageTimer.current(conversationId, olderCursor, messages)
      pageTimer.current = undefined
    }
  }, [measureHistory, conversationId, olderCursor, messages, isLoading, isFetchingOlder, olderError, error])
  const requestHistory = useCallback(() => {
    const oldest = messages.at(-1)
    if (measureHistory && oldest && olderCursor !== undefined) {
      pageTimer.current = startHistoryTiming(conversationId, olderCursor, oldest.id)
    }
    onLoadOlder()
  }, [measureHistory, conversationId, olderCursor, messages, onLoadOlder])
  const { updateMetrics, onReachOlder, onRetryOlder } = useMessageHistoryPagination({
    conversationId,
    cursor: olderCursor,
    hasOlder,
    isLoading,
    isFetchingOlder,
    error: olderError,
    onLoadOlder: measureHistory ? requestHistory : onLoadOlder,
  })

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      images?.viewport(event.nativeEvent.layoutMeasurement.height, event.nativeEvent.contentOffset.y)
      updateMetrics({
        contentHeight: event.nativeEvent.contentSize.height,
        viewportHeight: event.nativeEvent.layoutMeasurement.height,
        offset: event.nativeEvent.contentOffset.y,
      })
      // 倒序列表的最新端为 0。键盘弹起只忽略像素舍入，不沿用新消息的 80 dp 跟随区。
      atLatestRef.current = event.nativeEvent.contentOffset.y <= 1
      const nearBottom = event.nativeEvent.contentOffset.y <= 80
      nearBottomRef.current = nearBottom

      if (nearBottom) {
        setPendingNewMessageCount((currentCount) =>
          currentCount === 0 ? currentCount : 0
        )
      }
    },
    [images, updateMetrics]
  )

  // 逐页翻到末条后，用户滚到底才交回实时列表，布局变化或初始定位不能抢走阅读位置。
  function finishHistoryScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    if (
      event.nativeEvent.contentOffset.y <= 1 &&
      pagingWindow &&
      !pagingWindow.more &&
      !pagingWindow.loading &&
      !pagingWindow.gap &&
      !selection
    ) onReturnToLatest?.()
  }

  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    performPendingScroll(listRef, pendingScrollRef)
    updateMetrics({ contentHeight: height })
  }, [updateMetrics])

  const handleScrollToIndexFailed = useCallback((info: {
    averageItemLength: number
    index: number
  }) => {
    if (!pendingFocusedMessageIdRef.current || info.index !== requestedTargetIndexRef.current || targetScrollRetriesRef.current >= 2) return
    targetScrollRetriesRef.current += 1
    listRef.current?.scrollToOffset({
      animated: false,
      offset: info.averageItemLength * info.index,
    })
    clearTimeout(scrollRetryTimerRef.current)
    const messageId = pendingFocusedMessageIdRef.current
    scrollRetryTimerRef.current = setTimeout(() => {
      if (pendingFocusedMessageIdRef.current !== messageId || requestedTargetIndexRef.current !== info.index) return
      listRef.current?.scrollToIndex({
        animated: false,
        index: info.index,
        viewPosition: 0.5,
      })
    }, 100)
  }, [])

  const handleJumpToLatest = useCallback(() => {
    nearBottomRef.current = true
    setPendingNewMessageCount(0)
    scheduleScrollToLatest(listRef, pendingScrollRef, true)
  }, [])

  useEffect(() => {
    if (!isComposerFocused) return
    // Android 改变输入法高度也会再次发出 keyboardDidShow，只在首次弹起时回到底部。
    let visible = Keyboard.isVisible()
    const show = Keyboard.addListener("keyboardDidShow", () => {
      if (visible) return
      visible = true
      if (initialMessageId && focusedMessageIdRef.current !== initialMessageId) return
      if (!atLatestRef.current && isComposerFocused()) handleJumpToLatest()
    })
    const hide = Keyboard.addListener("keyboardDidHide", () => { visible = false })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [handleJumpToLatest, initialMessageId, isComposerFocused])

  if (error && messages.length === 0) {
    return (
      <ContentState message={error.message} tone="error">
        <View style={{ maxWidth: 240, width: "100%" }}>
          <AppButton
            accessibilityLabel="重新加载消息"
            onPress={onRetry}
            theme="gray"
            variant="outlined"
            width="100%"
          >
            重试
          </AppButton>
          {onReturnToLatest ? <AppButton accessibilityLabel="回到最新" onPress={onReturnToLatest} theme="gray" variant="outlined" width="100%">回到最新</AppButton> : null}
        </View>
      </ContentState>
    )
  }

  if (messages.length === 0) {
    return <View style={{ backgroundColor: colors.background0, flex: 1 }} />
  }

  const content = (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <FlatList
        ref={listRef}
        CellRendererComponent={images ? MessageCell : undefined}
        // 保留已挂载的相邻原生图片视图，实际附件仍由三屏范围控制。
        removeClippedSubviews={images ? false : undefined}
        contentContainerStyle={styles.content}
        data={listItems}
        windowSize={compactRenderWindow ? 5 : undefined}
        maxToRenderPerBatch={compactRenderWindow ? 6 : undefined}
        inverted
        ItemSeparatorComponent={MessageItemSeparator}
        // 支持长按头像提及时，只在 onTouchStart 收键盘，避免同一次拖动或松手让输入框再次失焦。
        keyboardDismissMode={onAvatarLongPress ? "none" : "on-drag"}
        keyboardShouldPersistTaps={onAvatarLongPress ? "always" : "handled"}
        keyExtractor={messageItemKeyExtractor}
        ListHeaderComponent={pagingWindow?.more ? (
          <View style={{ alignItems: "center", paddingVertical: 12 }}>
            <AppButton accessibilityLabel="加载更新消息" disabled={pagingWindow.loading} onPress={pagingWindow.onNewer} theme="gray" variant="outlined">
              {pagingWindow.loading ? "正在加载…" : pagingWindow.failed ? "重试加载更新消息" : "加载更新消息"}
            </AppButton>
          </View>
        ) : null}
        ListFooterComponent={
          <>
            {isFetchingOlder ? (
              <XGUILoadmore accessibilityLabel="正在加载更早的消息" />
            ) : hasOlder ? (
              <View style={{ alignItems: "center", paddingVertical: 12 }}>
                {olderError ? (
                  <Text style={{ color: colors.textPlaceholder, marginBottom: 8 }}>
                    加载更早消息失败
                  </Text>
                ) : null}
                <AppButton
                  accessibilityLabel={olderError ? "重试加载更早消息" : "加载更早消息"}
                  onPress={onRetryOlder}
                  theme="gray"
                  variant="outlined"
                >
                  {olderError ? "点击重试" : "加载更早消息"}
                </AppButton>
              </View>
            ) : null}
          </>
        }
        maintainVisibleContentPosition={maintainVisibleContentPosition}
        onContentSizeChange={handleContentSizeChange}
        onEndReached={onReachOlder}
        onLayout={(event) => {
          const viewportHeight = event.nativeEvent.layout.height
          images?.viewport(viewportHeight)
          updateMetrics({ viewportHeight })
        }}
        onEndReachedThreshold={0.2}
        onScroll={handleScroll}
        onScrollEndDrag={onReturnToLatest ? finishHistoryScroll : undefined}
        onMomentumScrollEnd={onReturnToLatest ? finishHistoryScroll : undefined}
        onScrollToIndexFailed={handleScrollToIndexFailed}
        onTouchStart={onContentTouch}
        viewabilityConfigCallbackPairs={viewabilityPairs}
        renderItem={({ item }) => {
          if (item.type === "time") return (
            <MessageTimeMarker
              color={colors.textPlaceholder}
              createdAt={item.createdAt}
            />
          )
          const navigable = allowHistoryNavigation && Boolean(item.message.replyTo || item.message.topic)
          const bubble = (
            <MessageBubble
              compact={compactRenderWindow}
              canAddReaction={
                canAddReaction && item.message.virtualType !== "topic_source"
              }
              canCreateTopic={
                canCreateTopic && item.message.virtualType !== "topic_source"
              }
              canRespondToChoice={
                canRespondToChoice && item.message.virtualType !== "topic_source"
              }
              currentUserId={currentUserId}
              highlighted={item.message.id === highlightedMessageId && highlightedMessageId === initialMessageId}
              highlightRequestKey={focusRequestKey}
              message={item.message}
              messageActionsEnabled={(!readOnly || navigable) && item.message.virtualType !== "topic_source" && !optimisticById.has(item.message.id)}
              nativeActionsEnabled={!readOnly && !selection}
              useTextActionSheet={useTextActionSheet}
              readOnlyCopy={readOnly && !!pagingWindow && !onReturnToLatest}
              optimisticClientMessageId={
                optimisticById.get(item.message.id)?.message.clientMessageId
              }
              optimisticStatus={optimisticById.get(item.message.id)?.status}
              imagePreview={optimisticById.get(item.message.id)?.imagePreview}
              onRetryMessage={onRetryMessage}
              onAvatarLongPress={onAvatarLongPress}
              onAvatarPress={onAvatarPress}
              onImagePress={onImagePress}
              onMentionPress={onMentionPress}
              onMessageLongPress={
                item.message.virtualType === "topic_source"
                  ? () => undefined
                  : onMessageLongPress
              }
              onLocateReplyMessage={item.message.virtualType === "topic_source" ? undefined : onLocateReplyMessage}
              onOpenRecord={onOpenRecord}
              onOpenTopic={onOpenTopic}
              onResourceError={onResourceError}
              onResourcePress={onResourcePress}
              onRespondChoice={
                item.message.virtualType === "topic_source"
                  ? undefined
                  : onRespondChoice
              }
              onSetReaction={
                item.message.virtualType === "topic_source"
                  ? undefined
                  : onSetReaction
              }
              onReactionUsers={item.message.virtualType ? undefined : onReactionUsers}
              onVoiceResourcePress={onVoiceResourcePress}
              onVideoPress={onVideoPress}
              resolveMentionLabel={resolveMentionLabel}
              resourceStates={compactRenderWindow && !("fileId" in item.message.body) && !getMessageImageResourceIds(item.message.body).length ? noResources : resourceStates}
              server={server}
            />
          )
          if (selection) {
            const { id } = item.message
            const selectable = selection.eligible.has(id)
            const checked = selection.selected.has(id)
            return (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel={formatClientMessageBodySummary(item.message.body, resolveMentionLabel)}
                accessibilityState={{ checked, disabled: !selectable }}
                disabled={!selectable}
                onPress={() => selection.toggle(id)}
                style={{ flexDirection: "row", alignItems: "center", paddingLeft: 12 }}
              >
                {!selectable ? <View style={{ width: 20 }} /> : checked ? (
                  <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: colors.brand, alignItems: "center", justifyContent: "center" }}>
                    <AppIcon icon={CheckIcon} size={14} color={colors.background0} strokeWidth={2.5} />
                  </View>
                ) : (
                  <AppIcon icon={CircleIcon} size={20} color={colors.foreground3} />
                )}
                <View style={{ flex: 1 }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  {bubble}
                </View>
              </Pressable>
            )
          }
          const media = allowMedia && ["image", "voice", "file", "video"].includes(item.message.body.type)
          if (!readOnly || allowHistoryNavigation || media || (onOpenRecord && item.message.body.type === "forward_bundle") || (onRetryMessage && optimisticById.get(item.message.id)?.status === "failed")) return bubble
          return (
            <View
              accessible
              accessibilityRole="text"
              accessibilityLabel={[item.message.author, formatClientMessageBodySummary(item.message.body, resolveMentionLabel)].filter(Boolean).join("：")}
              pointerEvents="none"
              testID="readonly-message-bubble"
            >
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {bubble}
              </View>
            </View>
          )
        }}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        style={listStyle}
      />

      {pendingNewMessageCount > 0 || (onReturnToLatest && !selection) ? (
        <View style={{ bottom: 18, justifyContent: "center", left: 0, position: "absolute", right: 0, flexDirection: "row" }}>
          <XGUIButton
            onPress={onReturnToLatest ?? handleJumpToLatest}
            size="mini"
            style={[
              styles.newMessagesButton,
              { backgroundColor: colors.background4 },
            ]}
            variant="secondary"
          >
            <View style={styles.newMessagesContent}>
              <AppIcon icon={ArrowDown02Icon} color={colors.textOnColor} size={iconSizes.small} />
              <Text
                style={[styles.newMessagesText, { color: colors.textOnColor }]}
              >
                {onReturnToLatest ? (pagingWindow?.gap ? "上下文不完整 · 回到最新" : "回到最新") : `${pendingNewMessageCount} 条新消息`}
              </Text>
            </View>
          </XGUIButton>
        </View>
      ) : null}
    </View>
  )
  return (
    <ChatAvatarViewport.Provider value={avatars}>
      <ImageWindowContext.Provider value={images}>{content}</ImageWindowContext.Provider>
    </ChatAvatarViewport.Provider>
  )
}

const maintainVisibleContentPosition = {
  autoscrollToTopThreshold: 80,
  minIndexForVisible: 0,
} as const

function MessageItemSeparator() {
  return <View style={{ height: 20 }} />
}

function messageItemKeyExtractor(item: MessageListItem) {
  return item.key
}

type PendingScroll = {
  animated: boolean
}

function MessageTimeMarker({
  color,
  createdAt,
}: {
  color: ReturnType<typeof useXGUITheme>["colors"]["textPlaceholder"]
  createdAt: string
}) {
  const label = formatMessageTimeMarker(createdAt)
  if (!label) return null

  return (
    <View style={{ alignItems: "center" }}>
      <Text style={{ color, fontSize: 13, lineHeight: 20 }}>{label}</Text>
    </View>
  )
}

function scheduleScrollToLatest(
  listRef: React.RefObject<FlatList<MessageListItem> | null>,
  pendingScrollRef: React.MutableRefObject<PendingScroll | null>,
  animated: boolean
) {
  pendingScrollRef.current = { animated }
  requestAnimationFrame(() => performPendingScroll(listRef, pendingScrollRef))
}

function performPendingScroll(
  listRef: React.RefObject<FlatList<MessageListItem> | null>,
  pendingScrollRef: React.MutableRefObject<PendingScroll | null>
) {
  const list = listRef.current
  const pendingScroll = pendingScrollRef.current
  if (!list || !pendingScroll) return

  pendingScrollRef.current = null
  list.scrollToOffset({ animated: pendingScroll.animated, offset: 0 })
}

function getNewMessages(
  messages: PresentedMessage[],
  previousNewestMessageId: string | null,
  previousMessagesLength: number
) {
  const previousNewestIndex = previousNewestMessageId
    ? messages.findIndex((message) => message.id === previousNewestMessageId)
    : -1

  if (previousNewestIndex > 0) {
    return messages.slice(0, previousNewestIndex)
  }
  if (previousNewestIndex === 0) {
    return []
  }

  const addedCount = Math.max(messages.length - previousMessagesLength, 1)
  return messages.slice(0, addedCount)
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: "flex-end",
    paddingBottom: 16,
    paddingTop: 16,
  },
  list: {
    flex: 1,
  },
  newMessagesButton: {
    borderRadius: 18,
    elevation: 4,
    height: 36,
    minHeight: 36,
    shadowColor: "#000000",
    shadowOffset: { height: 2, width: 0 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
  newMessagesContent: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
  },
  newMessagesText: {
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 20,
  },
})
