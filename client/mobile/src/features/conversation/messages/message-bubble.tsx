import { UIMessageCard } from "./ui-message";
import { MeetingMessageCard } from "@/features/rtc/meeting-message-card";
import AlertCircleIcon from "@hugeicons/core-free-icons/dist/esm/AlertCircleIcon";
import { AppIcon } from "@/components/icons/app-icon";
import { iconSizes } from "@/components/icons/icon-metrics";
import { memo, useRef } from "react";
import type { ImageRef } from "expo-image";
import { Pressable, View, type GestureResponderEvent } from "react-native";
import { Text } from "@/components/mi-sans-text";

import { AppAvatar } from "@/components/avatar/app-avatar";
import type { EntityReference } from "@/domain/entities/entity-profile";
import type { ServerTarget } from "@/core/server-target";
import type { ClientVideoMessageBody } from "@/core/models";
import type { ResourceLoadState } from "@/core/resource-models";
import { MessageBody } from "@/features/conversation/messages/message-body";
import { StickerMessage } from "@/features/conversation/stickers/sticker-message";
import { MessageChoice } from "@/features/conversation/messages/message-choice";
import { MessageHighlightOutline } from "@/features/conversation/messages/message-highlight-outline";
import { MessageReactionChips } from "@/features/conversation/messages/message-reactions";
import { TopicReplyPreview } from "@/features/conversation/topic/topic-reply-preview";
import {
  formatClientMessageBodySummary,
  type MessageMentionLabelResolver,
  type PresentedMessage,
} from "@/domain/messages/message-presenter";
import { XGUILoadingIcon, useXGUITheme } from "@/xgui";

export const MessageBubble = memo(function MessageBubble({
  compact = false,
  currentUserId,
  avatarType,
  highlighted = false,
  highlightRequestKey = 0,
  message,
  messageActionsEnabled = true,
  nativeActionsEnabled = true,
  readOnlyCopy = false,
  useTextActionSheet = false,
  canAddReaction,
  canCreateTopic,
  canRespondToChoice,
  onAvatarLongPress,
  onAvatarPress,
  onImagePress,
  onMentionPress,
  onMessageLongPress,
  onLocateReplyMessage,
  onOpenRecord,
  onOpenTopic,
  onResourceError,
  onRetryMessage,
  optimisticClientMessageId,
  optimisticStatus,
  imagePreview,
  onResourcePress,
  onRespondChoice,
  onSetReaction,
  onReactionUsers,
  onVoiceResourcePress,
  onVideoPress,
  resolveMentionLabel,
  resourceStates,
  server,
}: {
  avatarType?: "app" | "user";
  compact?: boolean;
  canAddReaction: boolean;
  canCreateTopic: boolean;
  canRespondToChoice: boolean;
  currentUserId: string;
  highlighted?: boolean;
  highlightRequestKey?: number;
  message: PresentedMessage;
  messageActionsEnabled?: boolean;
  nativeActionsEnabled?: boolean;
  readOnlyCopy?: boolean;
  useTextActionSheet?: boolean;
  onAvatarLongPress?: (sender: EntityReference) => void;
  onAvatarPress: (sender: EntityReference) => void;
  onImagePress: (fileId: string, messageId: string) => void;
  onMentionPress: (target: EntityReference) => void;
  onMessageLongPress: (message: PresentedMessage) => void;
  onLocateReplyMessage?: (message: PresentedMessage) => void;
  onOpenRecord?: (messageId: string) => void;
  onOpenTopic: (conversationId: string) => void;
  onRetryMessage?: (clientMessageId: string) => void;
  optimisticClientMessageId?: string;
  optimisticStatus?: "sending" | "failed";
  imagePreview?: ImageRef;
  onResourceError: (fileId: string) => void;
  onResourcePress: (fileId: string) => void;
  onRespondChoice?: (messageId: string, optionIds: string[]) => Promise<void>;
  onSetReaction?: (
    messageId: string,
    text: string,
    reacted: boolean,
  ) => Promise<void>;
  onReactionUsers?: (id: string, text: string) => void;
  onVoiceResourcePress: (fileId: string) => void;
  onVideoPress: (video: ClientVideoMessageBody) => void;
  resolveMentionLabel: MessageMentionLabelResolver;
  resourceStates: ReadonlyMap<string, ResourceLoadState>;
  server: ServerTarget;
}) {
  const { colors } = useXGUITheme();
  const didLongPressAvatarRef = useRef(false);
  const didLongPressReplyRef = useRef(false);
  const canLocateReply = Boolean(onLocateReplyMessage) && messageActionsEnabled;
  function handleReplyReferencePress(event: GestureResponderEvent) {
    event.stopPropagation();
    if (
      didLongPressReplyRef.current ||
      !messageActionsEnabled ||
      !message.replyTo
    )
      return;
    onLocateReplyMessage?.(message);
  }
  function handleReplyReferenceLongPress() {
    didLongPressReplyRef.current = true;
    if (messageActionsEnabled) onMessageLongPress(message);
  }

  if (message.role === "system") {
    return (
      <View style={{ alignItems: "center", paddingHorizontal: 24 }}>
        <View
          style={{
            maxWidth: "85%",
            position: "relative",
            ...(message.body.type === "card" && message.body.rtc
              ? {
                  width: 280,
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: colors.background2,
                }
              : {}),
          }}
        >
          {message.body.type === "card" && message.body.rtc ? (
            <MeetingMessageCard
              reference={message.body.rtc}
              content={message.body.description}
            />
          ) : (
            <Text
              style={{
                color: colors.textPlaceholder,
                fontSize: 13,
                lineHeight: 20,
                textAlign: "center",
              }}
            >
              {formatClientMessageBodySummary(
                message.body,
                resolveMentionLabel,
              )}
            </Text>
          )}
          {highlighted ? (
            <MessageHighlightOutline key={highlightRequestKey} />
          ) : null}
        </View>
      </View>
    );
  }

  const fromMe = message.role === "me";
  const allowsTextSelection =
    message.body.type === "text" || message.body.type === "markdown";
  const allowsTopicCreation = canCreateTopic && !message.topic;
  const messageSelectionNativeId =
    allowsTextSelection &&
    messageActionsEnabled &&
    nativeActionsEnabled &&
    !useTextActionSheet
      ? `magicchat-message:${message.canRevoke ? "1" : "0"}:${allowsTopicCreation ? "1" : "0"}:${message.id}`
      : undefined;
  const sender = message.sender;
  const sticker = message.body.type === "sticker";
  const canChangeReaction =
    !sticker &&
    message.body.type !== "forward_bundle" &&
    message.body.type !== "revoked";
  const flushImageBubble =
    (message.body.type === "image" || message.body.type === "video") &&
    !message.replyTo &&
    !message.topic;
  const videoHasFollowingContent =
    message.body.type === "video" &&
    (Boolean(message.body.caption) ||
      message.reactions.length > 0 ||
      Boolean(message.topic));
  const roundVideoBottom = !videoHasFollowingContent;
  const usesStructuredBubbleWidth =
    Boolean(message.topic) ||
    message.body.type === "voice" ||
    message.body.type === "video" ||
    message.body.type === "file" ||
    message.body.type === "chart" ||
    message.body.type === "forward_bundle" ||
    message.body.type === "link" ||
    message.body.type === "card" ||
    message.body.type === "ui" ||
    message.body.type === "choice";
  const structuredBubbleWidth =
    message.body.type === "chart" || message.body.type === "ui"
      ? "82%"
      : usesStructuredBubbleWidth
        ? "66%"
        : undefined;
  const avatar = sender ? (
    <Pressable
      accessibilityLabel={`查看${fromMe ? "我的" : message.author}资料`}
      accessibilityRole="button"
      onLongPress={
        onAvatarLongPress
          ? () => {
              didLongPressAvatarRef.current = true;
              onAvatarLongPress(sender);
            }
          : undefined
      }
      onPress={() => {
        if (didLongPressAvatarRef.current) {
          didLongPressAvatarRef.current = false;
          return;
        }
        onAvatarPress(sender);
      }}
      onPressIn={() => {
        didLongPressAvatarRef.current = false;
      }}
      style={{ height: 36, width: 36 }}
    >
      <MessageAvatar
        chatMessageId={message.id}
        entityId={sender.id}
        avatar={message.avatar}
        name={fromMe ? "我" : message.author}
        server={server}
        type={avatarType ?? (message.sender?.type === "app" ? "app" : "user")}
      />
    </Pressable>
  ) : (
    <MessageAvatar
      chatMessageId={message.id}
      avatar={message.avatar}
      name={fromMe ? "我" : message.author}
      server={server}
      type={avatarType ?? (message.sender?.type === "app" ? "app" : "user")}
    />
  );

  const author = (
    <Text
      numberOfLines={1}
      onLongPress={
        onReactionUsers &&
        nativeActionsEnabled &&
        messageActionsEnabled &&
        allowsTextSelection
          ? () => onMessageLongPress(message)
          : undefined
      }
      style={{
        color: colors.textSecondary,
        fontSize: 12,
        lineHeight: 16,
        includeFontPadding: false,
        marginTop: -2,
      }}
    >
      {message.author}
    </Text>
  );
  return (
    <View
      style={{
        alignItems: "flex-start",
        flexDirection: "row",
        gap: 7,
        justifyContent: fromMe ? "flex-end" : "flex-start",
        paddingHorizontal: 13,
      }}
    >
      {!fromMe ? avatar : null}
      <View
        style={{
          alignItems: fromMe ? "flex-end" : "flex-start",
          gap: 2,
          maxWidth: "82%",
          width: structuredBubbleWidth,
        }}
      >
        {compact ? (
          author
        ) : (
          <View style={{ alignItems: "center", flexDirection: "row", gap: 7 }}>
            {author}
          </View>
        )}

        <View
          collapsable={
            compact &&
            !messageSelectionNativeId &&
            !optimisticStatus &&
            !highlighted
          }
          nativeID={messageSelectionNativeId}
          style={{
            maxWidth: "100%",
            position: "relative",
            width: structuredBubbleWidth ? "100%" : undefined,
          }}
        >
          {fromMe && optimisticStatus ? (
            <View
              style={{
                left: -28,
                position: "absolute",
                top: "50%",
                transform: [{ translateY: -10 }],
              }}
            >
              {optimisticStatus === "sending" ? (
                <View
                  accessibilityLabel="消息发送中"
                  accessibilityRole="progressbar"
                >
                  <XGUILoadingIcon color={colors.textPlaceholder} size={20} />
                </View>
              ) : (
                <Pressable
                  accessibilityLabel="重新发送消息"
                  accessibilityRole="button"
                  disabled={!onRetryMessage || !optimisticClientMessageId}
                  hitSlop={8}
                  style={{
                    alignItems: "center",
                    height: 20,
                    justifyContent: "center",
                    width: 20,
                  }}
                  onPress={() => {
                    if (optimisticClientMessageId) {
                      onRetryMessage?.(optimisticClientMessageId);
                    }
                  }}
                >
                  <AppIcon
                    icon={AlertCircleIcon}
                    color={colors.destructive}
                    size={iconSizes.small}
                  />
                </Pressable>
              )}
            </View>
          ) : null}
          <View
            style={{
              backgroundColor: sticker
                ? "transparent"
                : fromMe
                  ? colors.brand1
                  : colors.background2,
              borderBottomLeftRadius: 10,
              borderBottomRightRadius: 10,
              borderTopLeftRadius: fromMe ? 10 : 3,
              borderTopRightRadius: fromMe ? 3 : 10,
              maxWidth: "100%",
              overflow: sticker ? "visible" : "hidden",
              padding: sticker || flushImageBubble ? 0 : 13,
              width: structuredBubbleWidth ? "100%" : undefined,
            }}
          >
            {message.replyTo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="定位被引用的原消息"
                disabled={!canLocateReply}
                onPressIn={() => {
                  didLongPressReplyRef.current = false;
                }}
                onPress={handleReplyReferencePress}
                onLongPress={handleReplyReferenceLongPress}
                style={({ pressed }) => ({
                  backgroundColor:
                    pressed && canLocateReply ? colors.foreground5 : undefined,
                  marginBottom: 7,
                  paddingLeft: 9,
                  position: "relative",
                })}
              >
                {({ pressed }) => (
                  <>
                    <View
                      pointerEvents="none"
                      style={{
                        backgroundColor:
                          pressed && canLocateReply
                            ? colors.brand
                            : colors.separator,
                        bottom: 0,
                        left: 0,
                        position: "absolute",
                        top: 0,
                        width: 2,
                      }}
                    />
                    <Text
                      numberOfLines={1}
                      style={{
                        color: colors.textSecondary,
                        fontSize: 14,
                        fontWeight: "600",
                        lineHeight: 21,
                      }}
                    >
                      {message.replyTo!.author}
                    </Text>
                    <Text
                      numberOfLines={2}
                      style={{
                        color: colors.textSecondary,
                        fontSize: 14,
                        lineHeight: 21,
                      }}
                    >
                      {message.replyTo!.summary}
                    </Text>
                  </>
                )}
              </Pressable>
            ) : null}
            {message.body.type === "sticker" ? (
              <StickerMessage
                body={message.body}
                messageId={message.id}
                onLongPress={
                  messageActionsEnabled && !optimisticStatus
                    ? () => onMessageLongPress(message)
                    : undefined
                }
              />
            ) : message.body.type === "ui" ? (
              <UIMessageCard body={message.body} messageId={message.id} currentUserId={currentUserId} server={server} resourceStates={resourceStates} onResourceError={onResourceError} onImagePress={(fileId) => onImagePress(fileId, message.id)} onLongPress={() => onMessageLongPress(message)} choice={message.uiChoice} canRespond={canRespondToChoice && Boolean(onRespondChoice)} onSubmitChoice={onRespondChoice ? (ids) => onRespondChoice(message.id, ids) : undefined} />
            ) : message.body.type === "choice" ? (
              <MessageChoice
                body={message.body}
                canRespond={canRespondToChoice}
                choice={message.choice}
                currentUserId={currentUserId}
                onLongPress={() => onMessageLongPress(message)}
                onMentionPress={onMentionPress}
                onRespond={
                  onRespondChoice
                    ? (optionIds) => onRespondChoice(message.id, optionIds)
                    : undefined
                }
                resolveMentionLabel={resolveMentionLabel}
                serverUrl={server.url}
              />
            ) : (
              <MessageBody
                body={message.body}
                imagePreview={imagePreview}
                onOpenRecord={
                  onOpenRecord ? () => onOpenRecord(message.id) : undefined
                }
                useTextActionSheet={
                  readOnlyCopy || (useTextActionSheet && messageActionsEnabled)
                }
                onMarkdownMenu={
                  messageSelectionNativeId
                    ? () => onMessageLongPress(message)
                    : undefined
                }
                bubbleTone={fromMe ? "mine" : "other"}
                currentUserId={currentUserId}
                flushImage={flushImageBubble}
                onImagePress={(fileId) => onImagePress(fileId, message.id)}
                onMentionPress={onMentionPress}
                onMessageLongPress={() => onMessageLongPress(message)}
                onResourceError={onResourceError}
                onResourcePress={onResourcePress}
                onVoiceResourcePress={onVoiceResourcePress}
                onVideoPress={onVideoPress}
                resolveMentionLabel={resolveMentionLabel}
                resourceStates={resourceStates}
                roundVideoBottom={roundVideoBottom}
                serverUrl={server.url}
              />
            )}
            {message.reactions.length > 0 ? (
              <View
                style={{
                  marginBottom: flushImageBubble ? 7 : undefined,
                  marginTop: 7,
                  paddingHorizontal: flushImageBubble ? 7 : undefined,
                }}
              >
                <MessageReactionChips
                  onViewUsers={
                    onReactionUsers
                      ? (text) => onReactionUsers(message.id, text)
                      : undefined
                  }
                  align={fromMe ? "end" : "start"}
                  canAdd={canAddReaction && canChangeReaction}
                  onSetReaction={
                    onSetReaction && canChangeReaction
                      ? (text, reacted) =>
                          onSetReaction(message.id, text, reacted)
                      : undefined
                  }
                  onUserPress={(user) =>
                    onAvatarPress({ id: user.id, type: user.type ?? "user" })
                  }
                  reactions={message.reactions}
                />
              </View>
            ) : null}
            {message.topic ? (
              <TopicReplyPreview
                onOpen={() => onOpenTopic(message.topic!.conversationId)}
                server={server}
                topic={message.topic}
              />
            ) : null}
          </View>
          {highlighted ? (
            <MessageHighlightOutline
              key={highlightRequestKey}
              style={{
                borderBottomLeftRadius: 12,
                borderBottomRightRadius: 12,
                borderTopLeftRadius: fromMe ? 12 : 5,
                borderTopRightRadius: fromMe ? 5 : 12,
              }}
            />
          ) : null}
        </View>

        {message.delegatedByName ? (
          <Text
            style={{
              color: colors.textPlaceholder,
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            由 {message.delegatedByName} 代发
          </Text>
        ) : null}
      </View>
      {fromMe ? avatar : null}
    </View>
  );
});

function MessageAvatar({
  avatar,
  chatMessageId,
  entityId,
  name,
  server,
  type,
}: {
  avatar: string;
  chatMessageId: string;
  entityId?: string;
  name: string;
  server: ServerTarget;
  type: "app" | "user";
}) {
  return (
    <AppAvatar
      accessibilityLabel={name}
      avatar={avatar}
      entityId={entityId}
      server={server}
      size="$3"
      type={type}
      chatMessageId={chatMessageId}
    />
  );
}
