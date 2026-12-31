import * as Haptics from "expo-haptics";
import { RTCActiveMeetingBanner } from "@/features/rtc/rtc-provider";
import { useEffect, useRef } from "react";
import {
  FlatList,
  PixelRatio,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/mi-sans-text";
import { recordMobilePerf } from "@/diagnostics/mobile-perf";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";

import { ContentState } from "@/components/feedback/content-state";
import { InlineError } from "@/components/feedback/inline-error";
import { ListItemContent } from "@/components/lists/list-item-content";
import { ElasticOverscroll } from "@/components/layout/elastic-overscroll";
import type { ServerTarget } from "@/core/server-target";
import { isBuiltinAssistantConversation } from "@/domain/conversations/conversation-order";
import { ConversationAvatar } from "@/features/messages/conversation-avatar";
import { MessageContentIcon } from "@/features/conversation/messages/message-content-icon";
import {
  findLatestUnreadConversationIndex,
  type ConversationListItemModel,
} from "@/features/messages/conversation-list-model";
import { ConversationPreferenceIndicators } from "@/features/messages/conversation-preference-indicators";
import {
  XGUIFilledSearchBar,
  XGUIButton,
  XGUIListCountFooter,
  useXGUITheme,
} from "@/xgui";

const ROW_HEIGHT = PixelRatio.roundToNearestPixel(64);

type ListProps = {
  errorMessage?: string;
  hasKeyword: boolean;
  isLoading: boolean;
  items: ConversationListItemModel[];
  scrollToUnreadRequest?: number;
  server: ServerTarget;
  onRefresh?: () => void;
  refreshing?: boolean;
  onLoadMore?: () => void;
  onConversationDelete: (item: ConversationListItemModel) => void;
  onConversationLongPress: (item: ConversationListItemModel) => void;
  onConversationMutedChange: (
    item: ConversationListItemModel,
    muted: boolean,
  ) => void;
  onConversationPinnedChange: (
    item: ConversationListItemModel,
    pinned: boolean,
  ) => void;
  onConversationPress: (conversationId: string) => void;
  onConversationPressIn?: (conversationId: string) => void;
  onSearchPress?: () => void;
  searchPlaceholder?: string;
};

export function ConversationList(props: ListProps) {
  const {
    errorMessage,
    hasKeyword,
    isLoading,
    items,
    scrollToUnreadRequest = 0,
    server,
  } = props;
  const listRef = useRef<FlatList<ConversationListItemModel>>(null);
  useEffect(() => {
    recordMobilePerf("messages.list_commit");
  });
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const latestUnreadIndex = findLatestUnreadConversationIndex(items);

  useEffect(() => {
    if (isLoading || scrollToUnreadRequest === 0 || latestUnreadIndex < 0)
      return;

    openSwipeableRef.current?.close();
    listRef.current?.scrollToIndex({
      animated: true,
      index: latestUnreadIndex,
      viewOffset: 8,
      viewPosition: 0,
    });
  }, [isLoading, latestUnreadIndex, scrollToUnreadRequest]);

  return (
    <ElasticOverscroll>
      {(elasticBindings) => (
        <FlatList
          {...elasticBindings}
          alwaysBounceVertical
          bounces
          overScrollMode={Platform.OS === "android" ? "never" : "always"}
          contentContainerStyle={
            isLoading || items.length === 0
              ? [styles.content, styles.emptyContent]
              : styles.content
          }
          // Let the first local preview read finish before mounting expensive row components.
          data={isLoading ? [] : items}
          onRefresh={props.onRefresh}
          refreshing={props.refreshing ?? false}
          maxToRenderPerBatch={4}
          windowSize={5}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => item.conversation.id}
          ListEmptyComponent={
            <ContentState
              loading={isLoading}
              message={
                isLoading
                  ? "正在加载会话"
                  : hasKeyword
                    ? "没有匹配的会话"
                    : "暂无会话"
              }
            />
          }
          ListFooterComponent={
            props.onLoadMore ? (
              <View style={{ padding: 16 }}>
                <XGUIButton
                  variant="secondary"
                  disabled={props.refreshing}
                  onPress={props.onLoadMore}
                >
                  加载更多会话
                </XGUIButton>
              </View>
            ) : !isLoading && items.length > 0 ? (
              <XGUIListCountFooter count={items.length} noun="对话" />
            ) : null
          }
          ListHeaderComponent={
            <View>
              {props.onSearchPress ? (
                <XGUIFilledSearchBar
                  accessibilityLabel={
                    props.searchPlaceholder ?? "搜索通讯录和聊天记录"
                  }
                  placeholder={props.searchPlaceholder}
                  onPress={props.onSearchPress}
                />
              ) : null}
              <InlineError message={errorMessage} />
              <RTCActiveMeetingBanner />
            </View>
          }
          onScrollBeginDrag={() => openSwipeableRef.current?.close()}
          onScrollToIndexFailed={({ averageItemLength, index }) => {
            listRef.current?.scrollToOffset({
              animated: false,
              offset: averageItemLength * index,
            });
            setTimeout(() => {
              listRef.current?.scrollToIndex({
                animated: true,
                index,
                viewOffset: 8,
                viewPosition: 0,
              });
            }, 50);
          }}
          ref={listRef}
          renderItem={({ item }) =>
            process.env.EXPO_PUBLIC_MOBILE_PERF === "1" &&
            process.env.EXPO_PUBLIC_MOBILE_MINIMAL_CONVERSATION_ROWS === "1" ? (
              <View
                style={{
                  height: ROW_HEIGHT,
                  justifyContent: "center",
                  paddingHorizontal: 14,
                }}
              >
                <Text>{item.conversation.name}</Text>
                <Text>{item.description}</Text>
              </View>
            ) : (
              <ConversationListItem
                item={item}
                last={false}
                onDelete={() => props.onConversationDelete(item)}
                onLongPress={() => props.onConversationLongPress(item)}
                onMutedChange={(muted) =>
                  props.onConversationMutedChange(item, muted)
                }
                onPinnedChange={(pinned) =>
                  props.onConversationPinnedChange(item, pinned)
                }
                onPress={() => props.onConversationPress(item.conversation.id)}
                onPressIn={() => {
                  openSwipeableRef.current?.close();
                  props.onConversationPressIn?.(item.conversation.id);
                }}
                onSwipeableClose={(swipeable) => {
                  if (openSwipeableRef.current === swipeable) {
                    openSwipeableRef.current = null;
                  }
                }}
                onSwipeableWillOpen={(swipeable) => {
                  if (
                    openSwipeableRef.current &&
                    openSwipeableRef.current !== swipeable
                  ) {
                    openSwipeableRef.current.close();
                  }
                  openSwipeableRef.current = swipeable;
                }}
                server={server}
              />
            )
          }
          showsVerticalScrollIndicator={false}
          style={styles.list}
        />
      )}
    </ElasticOverscroll>
  );
}

function ConversationListItem({
  item,
  last,
  onDelete,
  onLongPress,
  onMutedChange,
  onPinnedChange,
  onPress,
  onPressIn,
  onSwipeableClose,
  onSwipeableWillOpen,
  server,
}: {
  item: ConversationListItemModel;
  last: boolean;
  onDelete: () => void;
  onLongPress: () => void;
  onMutedChange: (muted: boolean) => void;
  onPinnedChange: (pinned: boolean) => void;
  onPress: () => void;
  onPressIn: () => void;
  onSwipeableClose: (swipeable: SwipeableMethods) => void;
  onSwipeableWillOpen: (swipeable: SwipeableMethods) => void;
  server: ServerTarget;
}) {
  const { colors } = useXGUITheme();
  const { conversation } = item;
  const didLongPressRef = useRef(false);
  const swipeableRef = useRef<SwipeableMethods | null>(null);
  const swipable = conversation.type !== "topic";
  const rowBackground = item.pinnedBackground
    ? colors.background0
    : colors.background2;

  function handlePress() {
    if (didLongPressRef.current) {
      didLongPressRef.current = false;
      return;
    }

    onPress();
  }

  const content = (
    <Pressable
      accessibilityLabel={`打开会话 ${conversation.name}`}
      delayLongPress={500}
      onLongPress={() => {
        didLongPressRef.current = true;
        if (conversation.type === "topic") return;

        swipeableRef.current?.close();
        void performLongPressHaptic();
        onLongPress();
      }}
      onPress={handlePress}
      onPressIn={() => {
        didLongPressRef.current = false;
        onPressIn();
      }}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? colors.background1 : rowBackground,
        },
      ]}
    >
      <ConversationRowContent
        item={item}
        server={server}
        last={last}
        rowBackground={rowBackground}
      />
    </Pressable>
  );

  if (!swipable) {
    return content;
  }

  return (
    <ReanimatedSwipeable
      friction={2}
      onSwipeableClose={() => {
        if (swipeableRef.current) onSwipeableClose(swipeableRef.current);
      }}
      onSwipeableWillOpen={() => {
        if (swipeableRef.current) onSwipeableWillOpen(swipeableRef.current);
      }}
      overshootRight={false}
      ref={swipeableRef}
      renderRightActions={() => (
        <ConversationSwipeActions
          item={item}
          onDelete={() => {
            swipeableRef.current?.close();
            onDelete();
          }}
          onMutedChange={(muted) => {
            swipeableRef.current?.close();
            onMutedChange(muted);
          }}
          onPinnedChange={(pinned) => {
            swipeableRef.current?.close();
            onPinnedChange(pinned);
          }}
        />
      )}
      rightThreshold={40}
    >
      {content}
    </ReanimatedSwipeable>
  );
}

type RowProps = { item: ConversationListItemModel; server: ServerTarget };

function ConversationRowContent({
  item,
  server,
  last,
  rowBackground,
}: RowProps & { last: boolean; rowBackground: string }) {
  const { colors } = useXGUITheme();
  const { conversation } = item;
  return (
    <>
      <View style={[styles.avatar, item.nested && styles.topicAvatar]}>
        {item.nested ? (
          <View
            accessible={false}
            pointerEvents="none"
            style={styles.topicArrow}
          >
            <MessageContentIcon
              kind="topic-arrow"
              color={colors.textPlaceholder}
              size={10}
            />
          </View>
        ) : null}
        <ConversationAvatar
          conversation={conversation}
          server={server}
          surroundingBackground={rowBackground}
          compact={item.nested}
        />
      </View>
      <View style={styles.rowContent}>
        <ListItemContent
          meta={item.lastMessageTime}
          subtitle={item.description}
          subtitleLeading={
            item.unreadAlertLabel ? (
              <Text
                style={{
                  color: colors.destructive,
                  fontSize: 12,
                  fontWeight: "600",
                  lineHeight: 20,
                }}
              >
                {item.unreadAlertLabel}
              </Text>
            ) : undefined
          }
          subtitleTrailing={
            <ConversationPreferenceIndicators conversation={conversation} />
          }
          title={conversation.name}
        />
      </View>
      {!last ? (
        <View
          pointerEvents="none"
          style={[styles.separator, { backgroundColor: colors.separator }]}
        />
      ) : null}
    </>
  );
}

function ConversationSwipeActions({
  item,
  onDelete,
  onMutedChange,
  onPinnedChange,
}: {
  item: ConversationListItemModel;
  onDelete: () => void;
  onMutedChange: (muted: boolean) => void;
  onPinnedChange: (pinned: boolean) => void;
}) {
  const { colors } = useXGUITheme();
  const { conversation } = item;
  const canPin = !isBuiltinAssistantConversation(conversation);

  return (
    <View style={styles.actions}>
      {canPin ? (
        <SwipeAction
          backgroundColor={colors.indigo}
          label={conversation.pinned ? "取消置顶" : "置顶"}
          onPress={() => onPinnedChange(!conversation.pinned)}
        />
      ) : null}
      <SwipeAction
        backgroundColor={colors.informationBarTipsStrongBackground}
        label={conversation.notificationMuted ? "取消免打扰" : "免打扰"}
        onPress={() => onMutedChange(!conversation.notificationMuted)}
      />
      <SwipeAction
        backgroundColor={colors.destructive}
        label="删除"
        onPress={onDelete}
      />
    </View>
  );
}

function SwipeAction({
  backgroundColor,
  label,
  onPress,
}: {
  backgroundColor: string;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor, opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <Text numberOfLines={1} style={styles.actionText}>
        {label}
      </Text>
    </Pressable>
  );
}

async function performLongPressHaptic() {
  try {
    if (Platform.OS === "android") {
      await Haptics.performAndroidHapticsAsync(
        Haptics.AndroidHaptics.Long_Press,
      );
      return;
    }

    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  } catch {
    // Haptics are optional feedback and must not block opening the action sheet.
  }
}

const styles = StyleSheet.create({
  action: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 80,
    paddingHorizontal: 10,
  },
  actionText: {
    color: "#FFFFFF",
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
  actions: {
    flexDirection: "row",
  },
  avatar: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    marginRight: 10,
    width: 44,
  },
  content: {
    flexGrow: 1,
  },
  emptyContent: {
    justifyContent: "center",
  },
  list: {
    flex: 1,
  },
  topicAvatar: {
    alignItems: "flex-end",
  },
  topicArrow: {
    left: 0,
    position: "absolute",
    top: 17,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    height: ROW_HEIGHT,
    paddingHorizontal: 16,
    paddingVertical: 10,
    position: "relative",
  },
  rowContent: {
    flex: 1,
    minWidth: 0,
  },
  separator: {
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    left: 68,
    position: "absolute",
    right: 16,
  },
});
