import MinimizeScreenIcon from "@hugeicons/core-free-icons/dist/esm/MinimizeScreenIcon";
import MaximizeScreenIcon from "@hugeicons/core-free-icons/dist/esm/MaximizeScreenIcon";
import PhoneData from "@hugeicons/core-free-icons/dist/esm/PhoneIcon";
import VideoData from "@hugeicons/core-free-icons/dist/esm/Video01Icon";
import CameraRotated01Icon from "@hugeicons/core-free-icons/dist/esm/CameraRotated01Icon";
import PictureInPictureOnIcon from "@hugeicons/core-free-icons/dist/esm/PictureInPictureOnIcon";
import { useIntegrations } from "@/providers/integration-provider";
import type { IntegrationClient } from "@/adapters/sdk/contracts";
import { resolveRTCPushRoute } from "@/adapters/sdk/push";
import { createMeetingSession } from "@/infrastructure/rtc/meeting-session";

import { attachRTCSystem } from "./rtc-system";
import { requestRTCNotifications } from "./notification-permission";
import { useLocalSearchParams } from "expo-router";

import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Alert,
  AppState,
  Keyboard,
  Platform,
  Pressable,
  StatusBar,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/mi-sans-text";
import {
  activeAccountMeeting,
  meetingTakenOver,
} from "../../../../shared/meeting-presence";
import {
  Phone,
  Video,
  ChevronRight,
  PictureInPicture2,
  Maximize2,
  Minimize2,
  SwitchCamera,
} from "@/components/icons/integration-icons";
import {
  configureSystemPictureInPicture,
  enterSystemPictureInPicture,
  subscribeSystemPictureInPicture,
  systemPictureInPictureActive,
} from "./system-picture-in-picture";
import {
  useIntegrationSession as useAuthenticatedSession,
  useIntegrationGeneration,
} from "@/providers/integration-session";
import { CompactIconButton } from "@/components/buttons/compact-icon-button";
import { AppHeader } from "@/components/navigation/app-header";
import { XGUIButton, useXGUITheme } from "@/xgui";
import { XGUIOverlay } from "@/xgui/components/xgui-overlay-host";
import {
  RTCController,
  incomingRTCInvitations,
  type RTCTransport,
} from "@/adapters/sdk/meetings";
import { MobileRTCMedia } from "./rtc-media";
import {
  createRTCDeviceID,
  getRTCRingDeviceID,
} from "@/infrastructure/rtc/device-id";
import { FloatingMeetingSurface } from "./floating-meeting-surface";
import { MeetingPage } from "./meeting-page";
import type { MeetingHomeAction } from "../../../../shared/meeting-home";
import { PrivateCallPage } from "./private-call-page";
import { participantMatches } from "@/domain/rtc/participant";
import type { AuthenticatedTarget } from "@/core/server-target";

const Context = createContext<{
  moduleEnabled: boolean;
  controller: RTCController;
  media: MobileRTCMedia;
  request: RTCTransport;
  origin: string;
  settings: boolean;
  moduleOpen: boolean;
  launchMode?: "audio" | "video";
  launchAction?: "schedule" | "join";
  launchRevision: number;
  openMeetings: (mode?: "audio" | "video", action?: "schedule" | "join") => void;
  scope: string;
  setSettings: (value: boolean) => void;
} | null>(null);
function createMeetingRuntime(
  session: AuthenticatedTarget,
  generation: number,
  sdk: Promise<IntegrationClient>,
) {
  const device = createRTCDeviceID();
  const media = new MobileRTCMedia();
  const transport = createMeetingSession(sdk, device, getRTCRingDeviceID);
  const request: RTCTransport = transport.request;
  const controller = new RTCController(transport.ready, media, session.userId);
  const module = {
    subscribe: controller.subscribe,
    getSnapshot: controller.getModuleSnapshot,
  };
  return {
    scope: JSON.stringify([
      session.id,
      session.url,
      session.userId,
      generation,
    ]),
    module,
    request,
    transport,
    media,
    controller,
  };
}

export function MobileRTCProvider({ children }: { children: ReactNode }) {
  const sdk = useIntegrations();
  if (!sdk) return <>{children}</>;
  return <ReadyMobileRTCProvider sdk={sdk}>{children}</ReadyMobileRTCProvider>;
}
function CallBackground({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ReactNode;
}) {
  return (
    <View
      style={{ flex: 1 }}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      {children}
    </View>
  );
}

function ReadyMobileRTCProvider({
  sdk,
  children,
}: {
  sdk: Promise<IntegrationClient>;
  children: ReactNode;
}) {
  const session = useAuthenticatedSession();
  const generation = useIntegrationGeneration();
  const [pageRuntime, setPageRuntime] = useState<{
    runtime: ReturnType<typeof createMeetingRuntime>;
    settings: boolean;
    launchMode?: "audio" | "video";
    launchAction?: "schedule" | "join";
    revision: number;
  } | null>(null);
  const runtime = useMemo(
    () => createMeetingRuntime(session, generation, sdk),
    [session, generation, sdk],
  );
  const pageSequence = useRef(0);
  const moduleOpen = pageRuntime?.runtime === runtime;
  const settings = moduleOpen && pageRuntime.settings;
  const [overlayVisible, setOverlayVisible] = useState(false);
  const onOverlayVisibility = useCallback(
    (visible: boolean) => setOverlayVisible(visible),
    [],
  );
  const setSettings = (value: boolean) =>
    setPageRuntime(
      value
        ? { runtime, settings: true, revision: ++pageSequence.current }
        : null,
    );
  const configuration = useSyncExternalStore(
    runtime.module.subscribe,
    runtime.module.getSnapshot,
  );
  useEffect(() => {
    if (!configuration.enabled) return;
    void requestRTCNotifications();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void requestRTCNotifications();
    });
    return () => subscription.remove();
  }, [configuration.enabled]);
  useEffect(
    () =>
      attachRTCSystem(
        runtime.controller,
        JSON.stringify([session.id, session.url, session.userId, generation]),
        async (event) => {
          const route = await resolveRTCPushRoute(await sdk, event.routeToken!);
          if (!route?.rtcSessionId || route.rtcInvitationId !== event.callUUID)
            return null;
          await runtime.controller.refresh();
          return route.rtcSessionId;
        },
      ),
    [runtime, session, generation, sdk],
  );
  useEffect(() => {
    runtime.controller.setForeground(AppState.currentState === "active", true);
    void runtime.controller.start().catch(() => undefined);
    let transition = 0;
    const subscription = AppState.addEventListener("change", (state) => {
      const revision = ++transition;
      if (state === "active") runtime.controller.setForeground(true);
      else if (state === "background")
        void (
          Platform.OS === "ios"
            ? enterSystemPictureInPicture(runtime.scope)
            : systemPictureInPictureActive(runtime.scope)
        )
          .catch(() => false)
          .then((pip) => {
            if (
              revision === transition &&
              AppState.currentState === "background"
            )
              runtime.controller.setForeground(pip, !pip);
          });
    });
    return () => {
      transition++;
      subscription.remove();
      runtime.controller.stop();
      runtime.transport.dispose();
    };
  }, [runtime]);
  return (
    <Context.Provider
      value={{
        ...runtime,
        origin: runtime.transport.origin || configuration.url,
        settings,
        moduleOpen,
        launchMode: moduleOpen ? pageRuntime.launchMode : undefined,
        launchAction: moduleOpen ? pageRuntime.launchAction : undefined,
        launchRevision: moduleOpen ? pageRuntime.revision : 0,
        openMeetings: (mode, action) => {
          const current = runtime.controller.getSnapshot();
          if (!current.mediaActive && !current.recovering && !current.joining)
            runtime.controller.close();
          setPageRuntime({
            runtime,
            settings: false,
            launchMode: mode,
            launchAction: action,
            revision: ++pageSequence.current,
          });
          runtime.controller.restore();
        },
        setSettings,
        scope: runtime.scope,
        moduleEnabled: configuration.enabled,
      }}
    >
      <CallBackground hidden={overlayVisible}>{children}</CallBackground>
      <CallHost onVisibilityChange={onOverlayVisibility} />
    </Context.Provider>
  );
}
export function RTCActiveMeetingBanner() {
  const runtime = useContext(Context);
  const state = useSyncExternalStore(
    runtime?.controller.subscribe ?? emptySubscribe,
    runtime?.controller.getSnapshot ?? emptySnapshot,
  );
  const { colors } = useXGUITheme();
  const meeting = activeAccountMeeting(state?.sessions ?? []);
  if (
    !runtime?.moduleEnabled ||
    !meeting ||
    meeting.connection?.id === meeting.lease?.connection_id ||
    state?.mediaActive ||
    state?.recovering ||
    state?.joining
  )
    return null;
  const Icon = meeting.media_mode === "audio" ? Phone : Video;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="会议进行中，查看或接管"
      onPress={() => {
        void runtime.controller
          .openRecord(meeting.id)
          .catch(() =>
            Alert.alert("打开会议失败", "会议状态已变化，请稍后重试"),
          );
      }}
      style={({ pressed }) => ({
        marginHorizontal: 8,
        marginBottom: 8,
        minHeight: 44,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 8,
        backgroundColor: colors.background1,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Icon size={18} color={colors.link} />
      <Text
        style={{
          flex: 1,
          color: colors.textPrimary,
          fontSize: 14,
          fontWeight: "500",
        }}
      >
        会议进行中
      </Text>
      <Text style={{ color: colors.link, fontSize: 12 }}>查看或接管</Text>
      <ChevronRight size={16} color={colors.link} />
    </Pressable>
  );
}

export function useRTCConversationActions(
  conversation: { id: string; type: string } | undefined,
) {
  const runtime = useContext(Context);
  const state = useSyncExternalStore(
    runtime?.controller.subscribe ?? emptySubscribe,
    runtime?.controller.getSnapshot ?? emptySnapshot,
  );
  return useMemo(() => {
    if (
      !runtime ||
      !runtime.moduleEnabled ||
      !state?.enabled ||
      !conversation ||
      conversation.type !== "direct"
    )
      return [];
    const meeting = state.sessions.find(
      (s) =>
        (s.conversation_id === conversation.id ||
          s.conversation_ids?.includes(conversation.id)) &&
        s.status !== "ended" &&
        s.kind === "call",
    );
    if (!meeting && !state.creationEnabled) return [];
    const audio = {
      icon: PhoneData,
      label: "语音通话",
      onPress: () => {
        if (meeting) runtime.controller.select(meeting);
        else void runtime.controller.begin(conversation.id, "audio");
      },
    };
    return [audio];
  }, [conversation, runtime, state]);
}
const emptySubscribe = () => () => {};
const emptySnapshot = () => null;
function CallHost({
  onVisibilityChange,
}: { onVisibilityChange?: (visible: boolean) => void } = {}) {
  const runtime = useContext(Context)!;
  const { controller, media } = runtime;
  const insets = useSafeAreaInsets();
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const { colors } = useXGUITheme();
  const invitation = incomingRTCInvitations(
    state.sessions,
    controller.serverNow(),
    state.incomingIds,
  )[0];
  const owns =
    state.mediaActive ||
    state.recovering ||
    (!!state.selected && controller.isJoining(state.selected.id)) ||
    (!!state.selected?.connection &&
      state.selected.status !== "ended" &&
      state.selected.connection.connection_phase !== "left");
  const session = !owns && invitation ? invitation : state.selected;
  const invitationKey = invitation
    ? JSON.stringify([
        runtime.scope,
        invitation.id,
        invitation.invitations
          .filter(
            (i) =>
              i.status === "pending" &&
              participantMatches(i, controller.userId),
          )
          .map((i) => i.id)
          .sort(),
      ])
    : null;
  const [dismissedInvitation, setDismissedInvitation] = useState<string | null>(
    null,
  );
  const [systemPiP, setSystemPiP] = useState(false);
  const [audioMini, setAudioMini] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [fullScreenControls, setFullScreenControls] = useState(false);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const presentationState = useRef({
    fullScreen,
    fullScreenControls,
    audioMini,
  });
  useLayoutEffect(() => {
    presentationState.current = { fullScreen, fullScreenControls, audioMini };
  }, [fullScreen, fullScreenControls, audioMini]);
  const ownedConnection = useRef<string | null>(null);
  useEffect(() => {
    const ownedSession = state.selected;
    if (
      state.mediaActive &&
      ownedSession?.connection?.connection_phase === "connected"
    ) {
      ownedConnection.current = ownedSession.connection.id;
    }
    if (
      !state.mediaActive &&
      !state.recovering &&
      !state.joining &&
      meetingTakenOver(ownedSession, ownedConnection.current)
    ) {
      ownedConnection.current = null;
      void configureSystemPictureInPicture(runtime.scope, false).catch(
        () => {},
      );
      setSystemPiP(false);
      setFullScreen(false);
      setFullScreenControls(false);
      setAudioMini(false);
      runtime.setSettings(false);
      controller.minimize();
      controller.close();
    }
  }, [
    state.selected,
    state.mediaActive,
    state.recovering,
    state.joining,
    controller,
    runtime,
  ]);
  const handleMenuOpenChange = useCallback((open: boolean) => {
    if (open) setFullScreenControls(false);
  }, []);
  useEffect(() => {
    if (!fullScreenControls) return;
    const timer = setTimeout(() => setFullScreenControls(false), 3000);
    return () => clearTimeout(timer);
  }, [fullScreenControls]);
  const pictureInPictureCall = owns && !!session && session.status !== "ended";
  // Reset presentation before committing the ended page so its exit stays visible.
  if (
    !pictureInPictureCall &&
    (fullScreen || fullScreenControls || systemPiP || audioMini)
  ) {
    setFullScreen(false);
    setFullScreenControls(false);
    setSystemPiP(false);
    setAudioMini(false);
  }
  useLayoutEffect(() => {
    if (
      !pictureInPictureCall &&
      state.selected?.status === "ended" &&
      ownedConnection.current
    )
      controller.restore();
  }, [pictureInPictureCall, state.selected?.status, controller]);
  useEffect(() => {
    void configureSystemPictureInPicture(
      runtime.scope,
      pictureInPictureCall && session?.kind !== "call",
      session?.media_mode === "audio",
    ).catch(() => {});
    return () => {
      void configureSystemPictureInPicture(runtime.scope, false).catch(
        () => {},
      );
    };
  }, [runtime.scope, pictureInPictureCall, session?.media_mode, session?.kind]);
  useEffect(() => {
    let restoreRequested = false;
    let startingPresentation:
      | (typeof presentationState.current & {
          sessionId: string;
          minimized: boolean;
        })
      | undefined;
    const restoreFullScreen = () => {
      restoreRequested = true;
      setFullScreen(true);
      setFullScreenControls(false);
      controller.restore();
      controller.setForeground(true);
    };
    const stop = subscribeSystemPictureInPicture(
      runtime.scope,
      (active, restore, presentation, starting) => {
        const presenting = active || !!starting;
        if (
          Platform.OS === "ios" &&
          starting &&
          !active &&
          !startingPresentation
        ) {
          const current = controller.getSnapshot();
          if (current.selected && current.selected.status !== "ended") {
            startingPresentation = {
              ...presentationState.current,
              sessionId: current.selected.id,
              minimized: current.minimized,
            };
          }
        }
        setSystemPiP(presenting);
        if (presenting) {
          if (active) startingPresentation = undefined;
          restoreRequested = false;
          // Android puts the Activity itself in PiP. AVKit owns a separate
          // window, so leave the underlying conversation interactive on iOS.
          setFullScreen(Platform.OS !== "ios");
          controller.minimize();
          setFullScreenControls(false);
          controller.setForeground(true);
        } else if (presentation === "compact") {
          startingPresentation = undefined;
          restoreRequested = true;
          setFullScreen(false);
          setFullScreenControls(false);
          setAudioMini(false);
          controller.minimize();
          controller.setForeground(
            AppState.currentState === "active",
            AppState.currentState !== "active",
          );
        } else if (restore === true) {
          startingPresentation = undefined;
          restoreFullScreen();
        } else if (startingPresentation) {
          // A failed automatic start has no manual promise to restore its UI.
          // Only roll back while the same live meeting still owns the source.
          const previous = startingPresentation;
          startingPresentation = undefined;
          restoreRequested = true;
          const current = controller.getSnapshot().selected;
          if (
            current?.id === previous.sessionId &&
            current.status !== "ended"
          ) {
            setFullScreen(previous.fullScreen);
            setFullScreenControls(previous.fullScreenControls);
            setAudioMini(previous.audioMini);
            if (previous.minimized) controller.minimize();
            else controller.restore();
            if (AppState.currentState !== "active")
              controller.setForeground(false, true);
          }
        } else if (!restoreRequested) {
          // Android also omits restore when PiP is closed in the background.
          // No further AppState event is guaranteed to stop the hidden camera.
          setFullScreen(false);
          setFullScreenControls(false);
          if (AppState.currentState !== "active")
            controller.setForeground(false, true);
        }
      },
    );
    return stop;
  }, [controller, runtime.scope]);
  useEffect(() => {
    if (state.error && !session) {
      Alert.alert("通话操作失败", state.error);
      controller.clearError();
    }
  }, [controller, state.error, session]);
  const hidden = !!(
    state.minimized &&
    !fullScreen &&
    !runtime.settings &&
    (owns || !invitation || dismissedInvitation === invitationKey)
  );
  const floating =
    (Platform.OS !== "ios" || session?.kind === "call") &&
    hidden &&
    owns &&
    !!session &&
    (session.kind === "call" || session.media_mode === "video" || audioMini) &&
    session.status !== "ended";
  const available = !!(
    runtime.origin &&
    (state.enabled || runtime.moduleOpen) &&
    (runtime.moduleEnabled || owns)
  );
  const presented = !!(session || runtime.moduleOpen);
  const detachedPiP = systemPiP && Platform.OS === "ios";
  const visible =
    available && presented && !detachedPiP && (!hidden || systemPiP);
  useLayoutEffect(() => {
    if (visible) Keyboard.dismiss();
  }, [visible]);
  useLayoutEffect(() => {
    onVisibilityChange?.(visible);
    return () => onVisibilityChange?.(false);
  }, [visible, onVisibilityChange]);
  if (!available) return null;
  const minimizeMeeting = () => {
    if (!session) return;
    setFullScreenControls(false);
    const currentSession = () => {
      const current = controller.getSnapshot().selected;
      return current?.id === session.id && current.status !== "ended";
    };
    const minimize = () => {
      if (!currentSession()) return;
      setAudioMini(session.media_mode === "audio");
      setFullScreen(false);
      controller.minimize();
    };
    if (Platform.OS === "ios") {
      // Start while the scene and source are visible, then reveal chat in the
      // same update that hides the source. AVKit owns the only iOS window.
      void enterSystemPictureInPicture(runtime.scope)
        .catch(() => false)
        .then((started) => {
          if (!currentSession()) return;
          if (!started) {
            setSystemPiP(false);
            setFullScreen(false);
            controller.restore();
            Alert.alert(
              "无法开启画中画",
              "系统暂时无法开启画中画，请稍后重试。",
            );
            return;
          }
          setSystemPiP(true);
          minimize();
        });
    } else minimize();
  };
  const dismiss = () => {
    if (fullScreen) {
      setFullScreen(false);
      return;
    }
    setFullScreen(false);
    setAudioMini(false);
    if (runtime.settings) runtime.setSettings(false);
    else if (session?.kind === "call" && (owns || invitation)) {
      if (!owns && invitation) setDismissedInvitation(invitationKey);
      controller.minimize();
    } else if (Platform.OS === "ios" && owns && session?.status !== "ended")
      minimizeMeeting();
    else if (owns || invitation) {
      if (!owns && invitation) setDismissedInvitation(invitationKey);
      controller.minimize();
    } else {
      runtime.setSettings(false);
      controller.close();
    }
  };
  return (
    <XGUIOverlay
      priority={1_000_000}
      modal={visible}
      onRequestClose={visible ? dismiss : undefined}
    >
      <View
        accessibilityViewIsModal={visible}
        pointerEvents="box-none"
        style={{ position: "absolute", inset: 0, zIndex: 1000 }}
      >
        {!detachedPiP && (fullScreen || systemPiP) && <StatusBar hidden />}
        <FloatingMeetingSurface
          mini={!!floating && !systemPiP}
          dock={
            (Platform.OS !== "ios" || session?.kind === "call") &&
            presented &&
            hidden &&
            !floating &&
            !systemPiP
          }
          textColor={colors.textPrimary}
          hidden={
            detachedPiP || !presented || (hidden && !floating && !systemPiP)
          }
          systemPiP={systemPiP}
          fullScreen={fullScreen}
          backgroundColor={colors.background0}
          onRestore={controller.restore}
          onCompact={
            Platform.OS !== "ios" && session?.media_mode === "audio"
              ? () => {
                  setFullScreen(false);
                  setAudioMini(false);
                  controller.minimize();
                }
              : undefined
          }
          onAccessibilityEscape={dismiss}
        >
          {!hidden &&
            !fullScreen &&
            !floating &&
            !systemPiP &&
            (runtime.settings || !owns || session?.media_mode !== "video") && (
              <AppHeader
                title={
                  runtime.settings
                    ? "来电设置"
                    : session
                      ? session.kind === "call"
                        ? "语音通话"
                        : session.status === "ended"
                          ? "会议详情"
                          : session.media_mode === "audio"
                            ? "语音会议"
                            : "视频会议"
                      : runtime.launchMode
                        ? runtime.launchMode === "audio"
                          ? "发起语音会议"
                          : "发起视频会议"
                        : runtime.launchAction === "schedule" ? "预约会议" : runtime.launchAction === "join" ? "加入会议" : "会议"
                }
                onBackPress={dismiss}
                safeArea={false}
              />
            )}
          {session?.kind === "call" && !runtime.settings ? (
            <PrivateCallPage
              key={session.id}
              controller={controller}
              media={media}
              session={session}
              incoming={!owns && !!invitation}
              mini={hidden || !!floating}
            />
          ) : (
            <MeetingPage
              key={runtime.scope + ":" + runtime.origin}
              origin={runtime.origin}
              controller={controller}
              media={media}
              request={runtime.request}
              session={session ?? undefined}
              settings={runtime.settings}
              launchMode={runtime.launchMode}
              launchAction={runtime.launchAction}
              launchRevision={runtime.launchRevision}
              visible={
                presented &&
                (!hidden ||
                  !!floating ||
                  (owns && session?.media_mode === "audio") ||
                  systemPiP)
              }
              mini={hidden || !!floating || systemPiP}
              fullScreen={fullScreen || systemPiP}
              systemPiP={systemPiP}
              mediaControls={
                !systemPiP &&
                !floating &&
                owns &&
                !!session &&
                !hidden &&
                !runtime.settings &&
                fullScreenControls && (
                  <View
                    style={{
                      position: "absolute",
                      top: 8 + (fullScreen ? insets.top : 0),
                      right: 8 + insets.right,
                      zIndex: 2,
                      flexDirection: "row",
                      padding: 2,
                      borderRadius: 22,
                      backgroundColor: "#16161699",
                    }}
                  >
                    {session.media_mode === "video" &&
                      state.mediaActive &&
                      state.camera && (
                        <CompactIconButton
                          icon={CameraRotated01Icon}
                          accessibilityLabel="翻转摄像头"
                          buttonSize={36}
                          iconColor="white"
                          disabled={state.busy || state.recovering}
                          loading={switchingCamera}
                          onPress={() => {
                            setSwitchingCamera(true);
                            void media
                              .switchCamera()
                              .catch(() => {
                                const now = controller.getSnapshot();
                                if (
                                  now.selected?.id === session.id &&
                                  now.camera &&
                                  now.mediaActive
                                )
                                  Alert.alert(
                                    "无法翻转摄像头",
                                    "请检查另一侧镜头是否可用，或关闭摄像头后重新打开。",
                                  );
                              })
                              .finally(() => setSwitchingCamera(false));
                          }}
                        />
                      )}
                    <CompactIconButton
                      icon={
                        fullScreen ? MinimizeScreenIcon : MaximizeScreenIcon
                      }
                      accessibilityLabel={
                        fullScreen
                          ? "退出全屏"
                          : session?.media_mode === "audio"
                            ? "全屏会议"
                            : "全屏视频"
                      }
                      buttonSize={36}
                      iconColor="white"
                      onPress={() => {
                        setFullScreenControls(false);
                        setFullScreen(!fullScreen);
                      }}
                    />
                    <CompactIconButton
                      icon={PictureInPictureOnIcon}
                      accessibilityLabel="画中画"
                      buttonSize={36}
                      iconColor="white"
                      onPress={minimizeMeeting}
                    />
                  </View>
                )
              }
              controlsVisible={fullScreenControls && !systemPiP && !floating}
              onToggleControls={() =>
                setFullScreenControls(!fullScreenControls)
              }
              onMenuOpenChange={handleMenuOpenChange}
              pictureInPictureScope={runtime.scope}
            />
          )}
        </FloatingMeetingSurface>
      </View>
    </XGUIOverlay>
  );
}
export function RTCConversationButtons({
  conversation,
}: {
  conversation: { id: string; type: string };
}) {
  const actions = useRTCConversationActions(conversation);
  if (!actions.length) return null;
  return (
    <View style={{ flexDirection: "row" }}>
      {actions.map((a) => (
        <CompactIconButton
          key={a.label}
          icon={a.icon}
          accessibilityLabel={a.label}
          onPress={a.onPress}
        />
      ))}
    </View>
  );
}

export function useRTCRecordAction(sessionId: string) {
  const runtime = useContext(Context);
  const state = useSyncExternalStore(
    runtime?.controller.subscribe ?? emptySubscribe,
    runtime?.controller.getSnapshot ?? emptySnapshot,
  );
  return runtime?.moduleEnabled && state?.enabled
    ? () => {
        void runtime.controller.openRecord(sessionId);
      }
    : undefined;
}
export function RTCRecordButton({ sessionId }: { sessionId: string }) {
  const runtime = useContext(Context);
  const state = useSyncExternalStore(
    runtime?.controller.subscribe ?? emptySubscribe,
    runtime?.controller.getSnapshot ?? emptySnapshot,
  );
  return runtime?.moduleEnabled && state?.enabled ? (
    <XGUIButton
      variant="secondary"
      size="mini"
      onPress={() => void runtime.controller.openRecord(sessionId)}
    >
      查看通话
    </XGUIButton>
  ) : null;
}

export function RTCNotificationRoute() {
  const runtime = useContext(Context);
  const controller = runtime?.controller;
  const moduleEnabled = runtime?.moduleEnabled;
  const params = useLocalSearchParams<{ rtcSessionId?: string }>();
  const id = typeof params.rtcSessionId === "string" ? params.rtcSessionId : "";
  useEffect(() => {
    if (moduleEnabled && controller && /^[a-f0-9-]{36}$/i.test(id))
      void controller.openRecord(id);
  }, [controller, moduleEnabled, id]);
  return null;
}
export function MobileRTCSettings() {
  const runtime = useContext(Context);
  const state = useSyncExternalStore(
    runtime?.controller.subscribe ?? emptySubscribe,
    runtime?.controller.getSnapshot ?? emptySnapshot,
  );
  if (!runtime?.moduleEnabled || !state?.enabled) return null;
  return (
    <XGUIButton
      size="mini"
      variant="secondary"
      onPress={() => runtime.setSettings(true)}
    >
      来电设置
    </XGUIButton>
  );
}

export function useRTCModuleActions() {
  const runtime = useContext(Context);
  return runtime?.moduleEnabled
    ? {
        openMeetings: runtime.openMeetings,
        openAction: (action: MeetingHomeAction) => action === "audio" || action === "video" ? runtime.openMeetings(action) : runtime.openMeetings(undefined, action),
        openSettings: () => runtime.setSettings(true),
      }
    : null;
}
