import { UIMessageCard } from "./ui-message";
import {
  documentCardPresentation,
  type DocumentCardMetadata,
} from "../../../../../shared/resource-card";
import { ResourceCardContent } from "@/components/resource-card-content";
import { MeetingMessageCard } from "@/features/rtc/meeting-message-card";
import Image01Icon from "@hugeicons/core-free-icons/dist/esm/Image01Icon";
import { AppIcon } from "@/components/icons/app-icon";
import { cardSummary } from "../../../../../shared/card-summary";
import { cardDisplayTitle } from "../../../../../shared/card-title";
import * as Clipboard from "expo-clipboard";
import { Image as PreviewImage, type ImageRef } from "expo-image";
import { parseContactLink } from "../../../../../shared/contact-links";
import { parseTaskLink } from "../../../../../shared/task-links";
import { parseDocumentLink } from "../../../../../shared/document-workspace";
import { useRouter } from "expo-router";
import { memo, useRef, useState } from "react";
import { Alert, Image, Linking, Platform, Pressable, View } from "react-native";
import { Text } from "@/components/mi-sans-text";
import { useMessageRendering } from "./rendering-policy";

import type { ClientMessageBody, ClientVideoMessageBody } from "@/core/models";
import type { ResourceLoadState } from "@/core/resource-models";
import {
  forgetLoadedAttachmentImage,
  hasLoadedAttachmentImage,
  markAttachmentImageLoaded,
} from "@/data/resources/attachment-resource-memory";
import type { EntityReference } from "@/domain/entities/entity-profile";
import {
  formatClientMessageBodySummary,
  formatFileSize,
  type MessageMentionLabelResolver,
} from "@/domain/messages/message-presenter";
import { MarkdownMessage } from "@/features/conversation/messages/markdown-message";
import { MessageChart } from "@/features/conversation/messages/message-chart";
import { CollapsibleMessageContent } from "@/features/conversation/messages/collapsible-message-content";
import { MessageMentionText } from "@/features/conversation/messages/message-mention-text";
import { MessageVideo } from "@/features/conversation/messages/message-video";
import { MessageContentIcon } from "@/features/conversation/messages/message-content-icon";
import { useOpenChatRecord } from "@/features/chat-records/chat-record-provider";
import { MessageActionButton } from "@/features/conversation/messages/message-action-button";
import { VoiceMessagePlayer } from "@/features/conversation/voice/voice-message-player";
import { useXGUITheme, useXGUIToast } from "@/xgui";

export const MessageBody = memo(function MessageBody({
  body,
  imagePreview,
  useTextActionSheet = false,
  onMarkdownMenu,
  bubbleTone,
  currentUserId,
  flushImage,
  onImagePress,
  onMentionPress,
  onMessageLongPress,
  onOpenRecord,
  onResourceError,
  onResourcePress,
  onVoiceResourcePress,
  onVideoPress,
  resolveMentionLabel,
  roundVideoBottom,
  resourceStates,
  serverUrl,
}: {
  body: ClientMessageBody;
  imagePreview?: ImageRef;
  useTextActionSheet?: boolean;
  onMarkdownMenu?: () => void;
  bubbleTone: "mine" | "other";
  currentUserId: string;
  flushImage: boolean;
  onImagePress: (fileId: string) => void;
  onMentionPress: (target: EntityReference) => void;
  onMessageLongPress: () => void;
  onOpenRecord?: () => void;
  onResourceError: (fileId: string) => void;
  onResourcePress: (fileId: string) => void;
  onVoiceResourcePress: (fileId: string) => void;
  onVideoPress: (video: ClientVideoMessageBody) => void;
  resolveMentionLabel: MessageMentionLabelResolver;
  roundVideoBottom: boolean;
  resourceStates: ReadonlyMap<string, ResourceLoadState>;
  serverUrl: string;
}) {
  const router = useRouter();
  const { colors } = useXGUITheme();
  const toast = useXGUIToast();
  const { compactText } = useMessageRendering();
  const retriedImageIds = useRef<Set<string> | null>(null);
  const didLongPressResourceRef = useRef(false);

  if (body.type === "ui") return <UIMessageCard body={body} currentUserId={currentUserId} server={{ id: serverUrl, url: serverUrl }} resourceStates={resourceStates} onImagePress={onImagePress} onResourceError={onResourceError} onLongPress={onMessageLongPress} canRespond={false} />;
  if (body.type === "text") {
    // 普通正文由外层 Text 直接处理 Emoji；只有可能含链接或提及的内容才需要拆成可点击片段。
    const plain =
      compactText &&
      !body.content.includes("{(@") &&
      !/https?:\/\//i.test(body.content);
    return (
      <CollapsibleMessageContent
        compact={compactText}
        tone={bubbleTone}
        variant="text"
      >
        <Text
          selectable={!useTextActionSheet}
          onLongPress={useTextActionSheet ? onMessageLongPress : undefined}
          style={{ color: colors.textPrimary, fontSize: 15, lineHeight: 23 }}
        >
          {plain ? (
            body.content
          ) : (
            <MessageMentionText
              content={body.content}
              currentUserId={currentUserId}
              onMentionPress={onMentionPress}
              resolveMentionLabel={resolveMentionLabel}
            />
          )}
        </Text>
      </CollapsibleMessageContent>
    );
  }

  if (body.type === "markdown") {
    const markdown = (
      <CollapsibleMessageContent
        compact={compactText}
        tone={bubbleTone}
        variant="markdown"
      >
        <MarkdownMessage
          content={body.content}
          selectable={!useTextActionSheet}
          onMessageMenu={onMarkdownMenu}
          currentUserId={currentUserId}
          onMentionPress={onMentionPress}
          resolveMentionLabel={resolveMentionLabel}
          serverUrl={serverUrl}
        />
      </CollapsibleMessageContent>
    );
    return useTextActionSheet ? (
      <Pressable onLongPress={onMessageLongPress}>{markdown}</Pressable>
    ) : (
      markdown
    );
  }

  if (body.type === "link") {
    return (
      <MessageLinkBody
        url={body.url}
        onLongPress={onMessageLongPress}
        onPress={() => void openExternalUrl(body.url)}
        title={body.title || "链接"}
      />
    );
  }

  if (body.type === "card") {
    if (body.rtc)
      return (
        <MeetingMessageCard
          reference={body.rtc}
          content={body.description}
          onLongPress={onMessageLongPress}
        />
      );
    return (
      <MessageLinkCard
        format={body.format}
        source={body.source}
        url={body.url}
        description={body.description}
        onLongPress={onMessageLongPress}
        onPress={
          body.url.trim()
            ? () => {
                const document = parseDocumentLink(body.url);
                if (document) {
                  if (Platform.OS === "web") {
                    window.open(
                      "/office/documents?" +
                        new URLSearchParams(
                          Object.entries(document).filter(
                            (entry): entry is [string, string] =>
                              typeof entry[1] === "string",
                          ),
                        ),
                      "_blank",
                      "noopener,noreferrer",
                    );
                    return;
                  }
                  router.push({
                    pathname: "/office/documents",
                    params: document,
                  });
                  return;
                }
                if (parseTaskLink(body.url)) {
                  toast.show({
                    message: "暂不支持查看任务",
                    modal: false,
                    type: "text",
                    duration: 1_000,
                  });
                  return;
                }
                const target = parseContactLink(body.url);
                if (target) onMentionPress(target);
                else if (body.url.startsWith("jiying:"))
                  Alert.alert("无法打开", "名片链接格式不正确。");
                else void openExternalUrl(body.url);
              }
            : undefined
        }
        title={cardDisplayTitle(body.title, body.url)}
      />
    );
  }

  if (body.type === "chart") {
    return <MessageChart chart={body} onLongPress={onMessageLongPress} />;
  }

  if (body.type === "file") {
    const state = body.fileId ? resourceStates.get(body.fileId) : undefined;
    const isLoading = state?.status === "loading";
    const isDownloaded = state?.status === "ready" && Boolean(state.resource);
    return (
      <Pressable
        accessible={false}
        onLongPress={() => {
          didLongPressResourceRef.current = true;
          onMessageLongPress();
        }}
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 12,
          width: "100%",
        }}
      >
        <MessageContentIcon
          color={colors.textPrimary}
          kind="attachment"
          size={28}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ color: colors.textPrimary, fontSize: 14, lineHeight: 24 }}
          >
            {body.name}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            {isLoading ? "下载中" : formatFileSize(body.sizeBytes)}
          </Text>
        </View>
        {body.fileId ? (
          <MessageActionButton
            accessibilityLabel={
              isLoading
                ? `正在下载文件 ${body.name}`
                : isDownloaded
                  ? `打开文件 ${body.name}`
                  : `下载并打开文件 ${body.name}`
            }
            kind={isLoading ? "loading" : isDownloaded ? "open" : "download"}
            disabled={isLoading}
            onLongPress={() => {
              didLongPressResourceRef.current = true;
              onMessageLongPress();
            }}
            onPress={() => {
              if (didLongPressResourceRef.current) {
                didLongPressResourceRef.current = false;
                return;
              }
              onResourcePress(body.fileId);
            }}
            onPressIn={() => {
              didLongPressResourceRef.current = false;
            }}
          />
        ) : null}
      </Pressable>
    );
  }

  if (body.type === "image") {
    const state = body.fileId ? resourceStates.get(body.fileId) : undefined;
    const size = getImageDisplaySize(
      body.width ?? imagePreview?.width,
      body.height ?? imagePreview?.height,
    );
    const image = !body.fileId ? (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel="待发图片"
        style={{
          ...size,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          borderRadius: 7,
          backgroundColor: colors.background1,
        }}
      >
        {imagePreview ? (
          <PreviewImage
            source={imagePreview}
            cachePolicy="none"
            contentFit="cover"
            style={size}
          />
        ) : (
          <AppIcon
            icon={Image01Icon}
            color={colors.textPlaceholder}
            size={28}
          />
        )}
      </View>
    ) : (
      <MessageImageThumbnail
        captioned={Boolean(body.caption)}
        onError={() => {
          retriedImageIds.current ??= new Set<string>();
          if (retriedImageIds.current.has(body.fileId)) return;
          retriedImageIds.current.add(body.fileId);
          onResourceError(body.fileId);
        }}
        onLongPress={onMessageLongPress}
        onPress={() => onImagePress(body.fileId)}
        size={size}
        state={state}
      />
    );

    if (!body.caption) return image;

    return (
      <View style={{ maxWidth: "100%", width: size.width }}>
        {image}
        <View
          style={{
            paddingBottom: flushImage ? 13 : undefined,
            paddingHorizontal: flushImage ? 13 : undefined,
            paddingTop: 7,
          }}
        >
          {body.captionType === "markdown" ? (
            <MarkdownMessage
              content={body.caption}
              currentUserId={currentUserId}
              onMentionPress={onMentionPress}
              resolveMentionLabel={resolveMentionLabel}
              selectable={false}
              serverUrl={serverUrl}
            />
          ) : (
            <Text
              style={{
                color: colors.textPrimary,
                fontSize: 15,
                lineHeight: 23,
              }}
            >
              <MessageMentionText
                content={body.caption}
                currentUserId={currentUserId}
                onMentionPress={onMentionPress}
                resolveMentionLabel={resolveMentionLabel}
              />
            </Text>
          )}
        </View>
      </View>
    );
  }

  if (body.type === "video") {
    const video = (
      <MessageVideo
        onLongPress={onMessageLongPress}
        onPress={body.fileId ? () => onVideoPress(body) : undefined}
        roundedBottom={roundVideoBottom}
      />
    );
    if (!body.caption) return video;
    return (
      <View style={{ maxWidth: "100%", width: "100%" }}>
        {video}
        <View
          style={{
            paddingBottom: flushImage ? 13 : undefined,
            paddingHorizontal: flushImage ? 13 : undefined,
            paddingTop: 7,
          }}
        >
          {body.captionType === "markdown" ? (
            <MarkdownMessage
              content={body.caption}
              currentUserId={currentUserId}
              onMentionPress={onMentionPress}
              resolveMentionLabel={resolveMentionLabel}
              selectable={false}
              serverUrl={serverUrl}
            />
          ) : (
            <Text
              style={{
                color: colors.textPrimary,
                fontSize: 15,
                lineHeight: 23,
              }}
            >
              <MessageMentionText
                content={body.caption}
                currentUserId={currentUserId}
                onMentionPress={onMentionPress}
                resolveMentionLabel={resolveMentionLabel}
              />
            </Text>
          )}
        </View>
      </View>
    );
  }

  if (body.type === "voice") {
    const state = body.fileId ? resourceStates.get(body.fileId) : undefined;
    return (
      <VoiceMessagePlayer
        durationMS={body.durationMS}
        fileId={body.fileId}
        onLongPress={onMessageLongPress}
        onResourceError={onResourceError}
        onResourceRequest={onVoiceResourcePress}
        state={state}
        transcript={body.transcript}
      />
    );
  }

  if (body.type === "forward_bundle") {
    const props = {
      body,
      onLongPress: onMessageLongPress,
      resolveMentionLabel,
    };
    return onOpenRecord ? (
      <ForwardBundleContent {...props} openRecord={onOpenRecord} />
    ) : (
      <ForwardBundleBody {...props} />
    );
  }

  if (body.type === "revoked") {
    return (
      <Text
        style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 23 }}
      >
        该消息已被撤回
      </Text>
    );
  }

  if (body.type === "unsupported") {
    return (
      <Text
        style={{ color: colors.textPlaceholder, fontSize: 15, lineHeight: 23 }}
      >
        {body.summary || "暂不支持查看该消息"}
      </Text>
    );
  }

  return (
    <Text
      style={{
        color: colors.textPrimary,
        fontSize: 15,
        lineHeight: 23,
        textAlign: "center",
      }}
    >
      {formatClientMessageBodySummary(body, resolveMentionLabel)}
    </Text>
  );
});

function MessageImageThumbnail({
  captioned,
  onError,
  onLongPress,
  onPress,
  size,
  state,
}: {
  captioned: boolean;
  onError: () => void;
  onLongPress: () => void;
  onPress: () => void;
  size: { height: number; width: number };
  state: ResourceLoadState | undefined;
}) {
  const resource = state?.resource;
  const { transientThumbnails } = useMessageRendering();

  if (!resource) {
    return (
      <MessageImageStatus
        captioned={captioned}
        error={state?.status === "error"}
        onLongPress={onLongPress}
        onPress={onPress}
        size={size}
      />
    );
  }

  return (
    <LoadedMessageImage
      key={transientThumbnails ? resource.uri : undefined}
      cached={state.status === "ready" && resource.source === "cache"}
      captioned={captioned}
      onError={onError}
      onLongPress={onLongPress}
      onPress={onPress}
      size={size}
      uri={resource.uri}
    />
  );
}

function LoadedMessageImage({
  cached = false,
  captioned,
  onError,
  onLongPress,
  onPress,
  size,
  uri,
}: {
  cached?: boolean;
  captioned: boolean;
  onError: () => void;
  onLongPress: () => void;
  onPress: () => void;
  size: { height: number; width: number };
  uri: string;
}) {
  const didLongPressRef = useRef(false);
  // 临时缩略图不进入第二份解码缓存，原图预览仍由图库负责。
  const { transientThumbnails: temporary } = useMessageRendering();
  const [status, setStatus] = useState<"error" | "loading" | "ready">(() =>
    !temporary && hasLoadedAttachmentImage(uri) ? "ready" : "loading",
  );
  // SDK 持有的本地文件可直接绘制，不要用灰层盖住已显示的原生图片等 JS 回调。
  const showImage = status === "ready" || (cached && status === "loading");
  const style = {
    height: size.height,
    opacity: showImage ? 1 : 0,
    width: size.width,
  };
  function failed() {
    if (!temporary) forgetLoadedAttachmentImage(uri);
    setStatus("error");
    onError();
  }
  function loaded() {
    if (!temporary) markAttachmentImageLoaded(uri);
    setStatus("ready");
  }

  return (
    <Pressable
      accessibilityLabel="查看图片"
      accessibilityRole="button"
      onLongPress={() => {
        didLongPressRef.current = true;
        onLongPress();
      }}
      onPress={() => {
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          return;
        }
        onPress();
      }}
      onPressIn={() => {
        didLongPressRef.current = false;
      }}
      style={{
        borderBottomLeftRadius: captioned ? 0 : 7,
        borderBottomRightRadius: captioned ? 0 : 7,
        borderTopLeftRadius: 7,
        borderTopRightRadius: 7,
        height: size.height,
        overflow: "hidden",
        width: size.width,
      }}
    >
      {temporary ? (
        <PreviewImage
          source={{ uri }}
          cachePolicy="none"
          contentFit="cover"
          allowDownscaling
          onLoad={loaded}
          onError={failed}
          style={style}
        />
      ) : (
        <Image
          onError={failed}
          onLoad={loaded}
          onLoadStart={() => {
            if (!hasLoadedAttachmentImage(uri)) setStatus("loading");
          }}
          resizeMode="cover"
          source={{ uri }}
          style={style}
        />
      )}
      {!showImage ? (
        <MessageImageStatus
          absolute
          captioned={captioned}
          error={status === "error"}
          size={size}
        />
      ) : null}
    </Pressable>
  );
}

function MessageImageStatus({
  absolute = false,
  captioned,
  error,
  onLongPress,
  onPress,
  size,
}: {
  absolute?: boolean;
  captioned: boolean;
  error: boolean;
  onLongPress?: () => void;
  onPress?: () => void;
  size: { height: number; width: number };
}) {
  const { colors } = useXGUITheme();
  const didLongPressRef = useRef(false);

  return (
    <Pressable
      accessible={!absolute}
      accessibilityLabel={error ? "图片加载失败" : "图片正在加载"}
      accessibilityRole="button"
      onLongPress={() => {
        didLongPressRef.current = true;
        onLongPress?.();
      }}
      onPress={() => {
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          return;
        }
        onPress?.();
      }}
      onPressIn={() => {
        didLongPressRef.current = false;
      }}
      pointerEvents={absolute ? "none" : "auto"}
      style={{
        alignItems: "center",
        backgroundColor: colors.background1,
        borderBottomLeftRadius: captioned ? 0 : 7,
        borderBottomRightRadius: captioned ? 0 : 7,
        borderTopLeftRadius: 7,
        borderTopRightRadius: 7,
        height: size.height,
        justifyContent: "center",
        left: absolute ? 0 : undefined,
        overflow: "hidden",
        position: absolute ? "absolute" : "relative",
        top: absolute ? 0 : undefined,
        width: size.width,
      }}
    />
  );
}

function MessageLinkBody({
  title,
  url,
  onLongPress,
  onPress,
}: {
  title: string;
  url: string;
  onLongPress: () => void;
  onPress: () => void;
}) {
  const { colors } = useXGUITheme();
  const toast = useXGUIToast();
  const didLongPressRef = useRef(false);

  async function copyLink() {
    try {
      await Clipboard.setStringAsync(url);
      toast.show({
        message: "链接已复制",
        modal: false,
        type: "text",
        duration: 1_000,
      });
    } catch {
      toast.show({
        message: "复制链接失败",
        modal: false,
        type: "text",
        duration: 1_000,
      });
    }
  }

  return (
    <View style={{ width: "100%" }}>
      <Pressable
        accessibilityLabel={`${title}，${url}`}
        accessibilityRole="link"
        onLongPress={() => {
          didLongPressRef.current = true;
          onLongPress();
        }}
        onPress={() => {
          if (didLongPressRef.current) {
            didLongPressRef.current = false;
            return;
          }
          onPress();
        }}
        onPressIn={() => {
          didLongPressRef.current = false;
        }}
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 12,
          width: "100%",
        }}
      >
        <MessageContentIcon color={colors.textPrimary} kind="link" size={28} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              color: colors.textPrimary,
              fontSize: 14,
              lineHeight: 24,
              paddingRight: 32,
            }}
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: colors.textSecondary,
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            {url}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityLabel="复制链接"
        accessibilityRole="button"
        hitSlop={10}
        onPress={() => void copyLink()}
        style={({ pressed }) => ({
          alignItems: "center",
          height: 24,
          justifyContent: "center",
          opacity: pressed ? 0.5 : 1,
          position: "absolute",
          right: 0,
          top: 0,
          width: 24,
        })}
      >
        <MessageContentIcon color={colors.textSecondary} kind="copy" />
      </Pressable>
    </View>
  );
}

function MessageLinkCard({
  format,
  source,
  url,
  description,
  onLongPress,
  onPress,
  title,
}: {
  url: string;
  description: string;
  onLongPress: () => void;
  onPress?: () => void;
  title: string;
} & DocumentCardMetadata) {
  const { colors } = useXGUITheme();
  const task = parseTaskLink(url);
  const contact = parseContactLink(url);
  const resource = documentCardPresentation({
    format,
    source,
    url,
    description,
  });
  const compact = Boolean(task || contact);
  const details = cardSummary(
    description,
    task ? "task" : (contact?.type ?? "group"),
  );
  const didLongPressRef = useRef(false);

  return (
    <Pressable
      accessibilityLabel={title}
      accessibilityRole="button"
      onLongPress={() => {
        didLongPressRef.current = true;
        onLongPress();
      }}
      onPress={() => {
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          return;
        }
        onPress?.();
      }}
      onPressIn={() => {
        didLongPressRef.current = false;
      }}
      style={{
        backgroundColor: "transparent",
        gap: compact ? 12 : 8,
        width: "100%",
        flexDirection: compact ? "row" : "column",
        alignItems: compact ? "center" : undefined,
      }}
    >
      {resource ? (
        <ResourceCardContent title={title} presentation={resource} />
      ) : (
        <>
          {compact && (
            <View style={{ flexShrink: 0 }}>
              <MessageContentIcon
                kind={task ? "task" : "contact"}
                color={colors.textPrimary}
                size={28}
              />
            </View>
          )}
          <View style={compact ? { flex: 1, minWidth: 0 } : { gap: 8 }}>
            <Text
              numberOfLines={compact ? 1 : undefined}
              style={{
                color: colors.textPrimary,
                fontSize: 15,
                fontWeight: "500",
                lineHeight: 23,
              }}
            >
              {title}
            </Text>
            {task ? (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                {!!details.status && (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textSecondary,
                      fontSize: 12,
                      flexShrink: 1,
                    }}
                  >
                    {details.status}
                  </Text>
                )}
                {!!details.status && !!details.priority && (
                  <MessageContentIcon kind="dot" color={colors.textSecondary} />
                )}
                {!!details.priority && (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.textSecondary,
                      fontSize: 12,
                      flexShrink: 1,
                    }}
                  >
                    {details.priority}
                  </Text>
                )}
              </View>
            ) : details.summary.trim() ? (
              <Text
                numberOfLines={compact ? 1 : 3}
                style={{
                  color: colors.textSecondary,
                  fontSize: compact ? 12 : 14,
                  lineHeight: 21,
                }}
              >
                {details.summary}
              </Text>
            ) : null}
          </View>
        </>
      )}
    </Pressable>
  );
}

type BundleProps = {
  body: Extract<ClientMessageBody, { type: "forward_bundle" }>;
  onLongPress: () => void;
  resolveMentionLabel: MessageMentionLabelResolver;
};

function ForwardBundleBody(props: BundleProps) {
  const openRecord = useOpenChatRecord();
  return <ForwardBundleContent {...props} openRecord={openRecord} />;
}

function ForwardBundleContent({
  body,
  onLongPress,
  resolveMentionLabel,
  openRecord,
}: BundleProps & {
  openRecord: (body: BundleProps["body"]) => void;
}) {
  const { colors } = useXGUITheme();
  const didLongPressRef = useRef(false);
  const firstItem = body.items[0];
  const firstSummary = firstItem
    ? firstItem.summary.trim() ||
      formatClientMessageBodySummary(firstItem.body, resolveMentionLabel)
    : "暂无消息";

  return (
    <Pressable
      accessibilityLabel={`聊天记录，${body.itemCount} 条`}
      accessibilityRole="button"
      onLongPress={() => {
        didLongPressRef.current = true;
        onLongPress();
      }}
      onPress={() => {
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          return;
        }
        openRecord(body);
      }}
      onPressIn={() => {
        didLongPressRef.current = false;
      }}
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 12,
        width: "100%",
      }}
    >
      <MessageContentIcon color={colors.textPrimary} kind="forward" size={28} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          style={{ color: colors.textPrimary, fontSize: 14, lineHeight: 24 }}
        >
          聊天记录
        </Text>
        <Text
          numberOfLines={1}
          style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 16 }}
        >
          {body.itemCount} 条 - {firstSummary}
        </Text>
      </View>
    </Pressable>
  );
}

function getImageDisplaySize(width?: number, height?: number) {
  const displayWidth = 240;
  if (!width || !height) return { height: 180, width: displayWidth };
  return {
    height: Math.min(300, Math.max(120, (displayWidth * height) / width)),
    width: displayWidth,
  };
}

async function openExternalUrl(url: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert("无法打开", "这个链接暂时无法打开。");
  }
}
