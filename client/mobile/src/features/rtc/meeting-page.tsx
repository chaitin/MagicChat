import * as Clipboard from "expo-clipboard";
import * as Crypto from "expo-crypto";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, View } from "react-native";
import { WebView } from "react-native-webview";
import type {
  RTCController,
  RTCSession,
  RTCTransport,
} from "@/adapters/sdk/meetings";
import { createMeetingPageBridge } from "@/infrastructure/rtc/page-bridge";
import type { MobileRTCMedia } from "./rtc-media";
import { RTCMediaView } from "./rtc-media-view";
import { Text } from "@/components/mi-sans-text";
import { XGUIButton, useXGUITheme } from "@/xgui";
import { MeetingLoadingState } from "@/components/feedback/meeting-loading-state";

type MeetingPageProps = {
  origin: string;
  controller: RTCController;
  media: MobileRTCMedia;
  request: RTCTransport;
  session?: RTCSession;
  settings?: boolean;
  launchMode?: "audio" | "video";
  launchAction?: "schedule" | "join";
  launchRevision?: number;
  visible?: boolean;
  mini?: boolean;
  fullScreen?: boolean;
  systemPiP?: boolean;
  controlsVisible?: boolean;
  mediaControls?: ReactNode;
  onToggleControls?: () => void;
  onMenuOpenChange?: (open: boolean) => void;
  pictureInPictureScope?: string;
};
export function MeetingPage(props: MeetingPageProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <NativeMeetingPage
      key={attempt}
      {...props}
      retry={() => setAttempt(attempt + 1)}
    />
  );
}
function NativeMeetingPage({
  origin,
  controller,
  media,
  request,
  session,
  settings = false,
  launchMode,
  launchAction,
  launchRevision = 0,
  visible = true,
  mini = false,
  fullScreen = false,
  systemPiP = false,
  controlsVisible = false,
  mediaControls,
  onToggleControls,
  onMenuOpenChange,
  pictureInPictureScope,
  retry,
}: MeetingPageProps & { retry: () => void }) {
  const view = useRef<WebView>(null);
  const { colors } = useXGUITheme();
  const [channel] = useState(() => Crypto.randomUUID());
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [documentGeneration, setDocumentGeneration] = useState(0);
  const [controlsHeight, setControlsHeight] = useState(176);
  const [menuOpen, setMenuOpen] = useState(false);
  const presentation = useRef({
    settings,
    launchMode,
    launchAction,
    revision: launchRevision,
  });
  useLayoutEffect(() => {
    presentation.current = { settings, launchMode, launchAction, revision: launchRevision };
  }, [settings, launchMode, launchAction, launchRevision]);
  const publishPresentation = useCallback(() => {
    view.current?.injectJavaScript(
      `window.dispatchEvent(new MessageEvent("message",{data:${JSON.stringify(JSON.stringify({ v: 1, channel, kind: "presentation", ...presentation.current }))}}));true;`,
    );
  }, [channel]);
  const dismissMenus = () => {
    view.current?.injectJavaScript(
      `window.dispatchEvent(new Event("magicmeet:dismiss-menus"));true;`,
    );
    setMenuOpen(false);
  };
  const bridge = useRef<ReturnType<typeof createMeetingPageBridge> | null>(
    null,
  );
  useLayoutEffect(() => {
    const connected = createMeetingPageBridge({
      origin,
      channel,
      controller,
      request,
      send: (value) =>
        view.current?.injectJavaScript(
          `window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(JSON.stringify(value))}}));true;`,
        ),
      copy: async (text) => {
        await Clipboard.setStringAsync(text);
      },
      speaker: (value) => media.speaker(value),
      resumeAudio: () => media.resumeAudio(),
      supportsScreenShare: () => media.supportsScreenShare(),
      onMenuOpen: (open) => {
        setMenuOpen(open);
        onMenuOpenChange?.(open);
      },
      onControlsHeight: setControlsHeight,
      onReady: () => {
        publishPresentation();
        setReady(true);
        setError("");
      },
    });
    bridge.current = connected;
    return () => {
      connected.close();
      if (bridge.current === connected) bridge.current = null;
    };
  }, [
    origin,
    channel,
    controller,
    request,
    media,
    publishPresentation,
    onMenuOpenChange,
  ]);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(
      () => setError("会议页面未能连接，请检查会议服务已更新且地址可访问。"),
      20000,
    );
    return () => clearTimeout(timer);
  }, [ready, documentGeneration]);
  useEffect(() => {
    if (ready) publishPresentation();
  }, [ready, settings, launchMode, launchAction, launchRevision, publishPresentation]);
  // One document per authenticated account; opening a panel never reloads it.
  const uri = origin + "/embed/native";
  const owns =
    controller.getSnapshot().mediaActive ||
    controller.getSnapshot().recovering ||
    (!!session && controller.isJoining(session.id));
  const videoStage = !settings && owns && !!session;
  const hideWebView = mini || (fullScreen && videoStage);
  return (
    <View
      style={{
        flex: 1,
        backgroundColor:
          videoStage && session?.media_mode === "video"
            ? "#202020"
            : colors.background0,
      }}
    >
      {videoStage && (
        <View
          accessibilityLabel={
            session?.media_mode === "audio" ? "会议成员区域" : "会议视频区域"
          }
          style={{
            flex: 1,
            minHeight: 0,
            backgroundColor:
              session?.media_mode === "audio" ? "#f5f5f5" : "#202020",
            zIndex: 1,
          }}
        >
          <RTCMediaView
            media={media}
            session={session}
            visible={visible}
            mini={mini}
            fullScreen={fullScreen}
            systemPiP={systemPiP}
            controlsVisible={controlsVisible}
            mediaControls={mediaControls}
            onToggleControls={onToggleControls}
            pictureInPictureScope={pictureInPictureScope}
          />
          {menuOpen && (
            <Pressable
              accessibilityLabel="关闭会议菜单"
              onPress={dismissMenus}
              style={{ position: "absolute", inset: 0, zIndex: 5 }}
            />
          )}
        </View>
      )}
      {error && !mini && (
        <View>
          <Text accessibilityRole="alert">{error}</Text>
          <XGUIButton size="mini" onPress={retry}>
            重试会议页面
          </XGUIButton>
          {owns && (
            <XGUIButton
              size="mini"
              onPress={() => {
                void controller
                  .leave()
                  .catch((reason) =>
                    setError(
                      reason instanceof Error ? reason.message : "离开会议失败",
                    ),
                  );
              }}
            >
              挂断通话
            </XGUIButton>
          )}
        </View>
      )}
      {videoStage && !mini && !fullScreen && (
        <View
          pointerEvents="none"
          style={{ height: controlsHeight, maxHeight: "45%", flex: 0 }}
        />
      )}
      <View
        style={
          hideWebView
            ? { height: 0, flex: 0, overflow: "hidden" }
            : videoStage
              ? { position: "absolute", inset: 0, zIndex: menuOpen ? 3 : 0 }
              : { flex: 1, backgroundColor: colors.background0 }
        }
      >
        <WebView
          ref={view}
          source={{ uri }}
          originWhitelist={[origin]}
          javaScriptEnabled
          mixedContentMode="never"
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
          setSupportMultipleWindows={false}
          // Capture stays in the native runtime; a remote page cannot acquire a
          // second microphone/camera through WebView permission prompts.
          // The WebView dependency patch enforces this prop on Android as well.
          mediaCapturePermissionGrantType="deny"
          injectedJavaScriptBeforeContentLoaded={`window.__magicMeetHost=${JSON.stringify({ v: 1, channel })};true;`}
          injectedJavaScript={`window.__magicMeetHost=${JSON.stringify({ v: 1, channel })};window.dispatchEvent(new Event('magicmeet:host-ready'));true;`}
          onShouldStartLoadWithRequest={(request) => {
            try {
              const url = new URL(request.url);
              return url.origin === origin && url.pathname === "/embed/native";
            } catch {
              return false;
            }
          }}
          onMessage={(event) => {
            void bridge.current?.receive(
              event.nativeEvent.data,
              event.nativeEvent.url,
            );
          }}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          bounces={false}
          overScrollMode="never"
          onLoadStart={() => {
            setMenuOpen(false);
            bridge.current?.beginDocument();
            setReady(false);
            setError("");
            setDocumentGeneration((value) => value + 1);
          }}
          onLoadEnd={() => {
            bridge.current?.publish();
            publishPresentation();
          }}
          onError={(event) =>
            setError(event.nativeEvent.description || "会议页面加载失败")
          }
          onHttpError={(event) =>
            setError(`会议页面无法加载（HTTP ${event.nativeEvent.statusCode}）`)
          }
          onRenderProcessGone={() =>
            setError("会议页面已停止，请重试；原生通话仍在运行")
          }
          onContentProcessDidTerminate={() => {
            setError("会议页面已停止，可最小化后重新打开；原生通话仍在运行");
          }}
          style={
            mini
              ? { height: 0, flex: 0, opacity: 0 }
              : {
                  flex: 1,
                  backgroundColor: videoStage
                    ? "transparent"
                    : colors.background0,
                }
          }
          containerStyle={
            hideWebView ? { height: 0, flex: 0, overflow: "hidden" } : undefined
          }
          pointerEvents={mini ? "none" : "auto"}
        />
        {!ready && !error && !mini && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              inset: 0,
              backgroundColor: colors.background0,
            }}
          >
            <MeetingLoadingState />
          </View>
        )}
      </View>
    </View>
  );
}
