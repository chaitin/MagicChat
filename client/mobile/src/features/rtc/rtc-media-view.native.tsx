import { participantID } from "@/domain/rtc/participant";
import {
  rtcPresentationLayout,
  type RTCVideoTile,
} from "@/domain/rtc/video-layout";
import { rtcVideoStage } from "@/domain/rtc/video-stage";
import { observePictureInPictureVideo } from "@/infrastructure/rtc/picture-in-picture-video";
import type { RTCSession } from "@/adapters/sdk/meetings";
import { XGUIButton } from "@/xgui";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  Pressable,
  Image,
  Platform,
  ScrollView,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { VideoTrack, useTrackVolume } from "@livekit/react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { startIOSPIP, stopIOSPIP } from "@livekit/react-native-webrtc";
import { registerIOSPictureInPicture } from "./system-picture-in-picture";
import type { Participant } from "livekit-client";
import { MobileRTCMedia } from "./rtc-media";
import { Text } from "@/components/mi-sans-text";
import {
  LayoutGrid,
  PanelsTopLeft,
} from "@/components/icons/integration-icons";
import { measuredAudioLevel, SpeakingIndicator } from "./speaking-indicator";

const initialView = {
  page: 0,
  peoplePage: 0,
  speakerView: false,
  peopleHidden: false,
  selectedShare: undefined as string | undefined,
  pinnedCamera: undefined as { shareKey: string; identity: string } | undefined,
};

function microphoneFor(participant: Participant) {
  return [...(participant.audioTrackPublications?.values() ?? [])].find(
    (p) => p.source === "microphone",
  );
}

function tilePublication(tile: RTCVideoTile<Participant>) {
  for (const publication of tile.participant.videoTrackPublications.values())
    if (
      publication.source === tile.source &&
      !publication.isMuted &&
      (!tile.trackSid || publication.trackSid === tile.trackSid)
    )
      return publication;
}

const gap = 8;
const videoTileBackground = "#2b2b2b";

function NativeVideoTile({
  tile,
  name,
  avatar,
  audioOnly = false,
  visible = true,
  style,
  onFocus,
  onToggleControls,
  mini = false,
  pictureInPictureScope,
}: {
  tile: RTCVideoTile<Participant>;
  name: string;
  avatar?: string;
  audioOnly?: boolean;
  visible?: boolean;
  style?: StyleProp<ViewStyle>;
  onFocus?: () => void;
  onToggleControls?: () => void;
  mini?: boolean;
  pictureInPictureScope?: string;
}) {
  const videoRef = useRef<ComponentRef<typeof VideoTrack>>(null);
  const [failedAvatar, setFailedAvatar] = useState<string>();
  useEffect(() => {
    if (Platform.OS !== "ios" || !pictureInPictureScope) return;
    return registerIOSPictureInPicture(
      pictureInPictureScope,
      () => {
        if (videoRef.current) startIOSPIP(videoRef);
      },
      () => {
        if (videoRef.current) stopIOSPIP(videoRef);
      },
    );
  }, [pictureInPictureScope]);
  // AVKit floats over chat as well as other apps. Keep it alive across app
  // returns; only its close/expand controls or ending the call should stop it.
  const iosPIP =
    pictureInPictureScope && Platform.OS === "ios"
      ? {
          meetingScope: pictureInPictureScope,
          enabled: true,
          startAutomatically: true,
          stopAutomatically: false,
        }
      : undefined;
  const microphone = microphoneFor(tile.participant);
  // A missing subscription or a silent input does not mean the user muted.
  const muted =
    microphone?.isMuted ?? tile.participant.isMicrophoneEnabled === false;
  const publication = tilePublication(tile);
  const volumeTrack =
    iosPIP && (audioOnly || !publication?.track) && visible && !muted
      ? microphone?.audioTrack
      : undefined;
  const volume = useTrackVolume(volumeTrack);
  const pipLevel =
    volumeTrack && Number.isFinite(volume) && volume > 0
      ? Math.min(1, volume)
      : visible && !muted
        ? measuredAudioLevel(tile.participant)
        : 0;
  const label = tile.source === "screen_share" ? `${name}的屏幕` : name;
  const sharing = tile.source === "screen_share";
  const objectFit = sharing ? "contain" : "cover";
  const mirror =
    !sharing &&
    !!publication?.isLocal &&
    publication.track?.mediaStreamTrack.getSettings().facingMode === "user";
  const dimensions =
    !audioOnly && publication?.track ? publication.dimensions : undefined;
  const pipOptions = {
    ...iosPIP,
    preferredSize:
      dimensions?.width && dimensions.height
        ? dimensions
        : !audioOnly && !sharing && publication?.track
          ? { width: 240, height: 240 }
          : { width: 320, height: 180 },
    audioFallback: {
      name: tile.participant.isLocal && !sharing ? label + "（我）" : label,
      avatar: avatar ?? "",
      sharing,
      muted,
      level: pipLevel,
    },
  };
  const image =
    avatar && avatar !== failedAvatar ? (
      <Image
        source={{ uri: avatar }}
        resizeMode="cover"
        onError={() => setFailedAvatar(avatar)}
        accessibilityLabel={`${name}的头像`}
        style={{ position: "absolute", inset: 0 }}
      />
    ) : null;
  const audioCard = (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        alignItems: "center",
        justifyContent: "center",
        gap: mini ? 8 : 12,
        padding: 12,
        backgroundColor: "#ffffff",
      }}
    >
      <View
        style={{
          width: 64,
          height: 64,
          borderRadius: 32,
          backgroundColor: "#e3f5f2",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <Text style={{ color: "#148579", fontSize: 16 }}>
          {name.slice(0, 2)}
        </Text>
        {image}
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          maxWidth: "100%",
        }}
      >
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: "#303030", fontSize: 14 }}
        >
          {name}
        </Text>
        <SpeakingIndicator participant={tile.participant} visible={visible} />
      </View>
    </View>
  );
  const videoPlaceholder = (
    <View
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: videoTileBackground,
      }}
    >
      {tile.source === "screen_share" ? (
        <Text style={{ color: "#f5f5f5" }}>正在加载共享画面…</Text>
      ) : (
        <View
          style={{
            width: 48,
            height: 48,
            borderRadius: 24,
            overflow: "hidden",
            backgroundColor: "#3b4348",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: "#f5f5f5", fontSize: 16 }}>
            {name.slice(0, 2)}
          </Text>
          {image}
        </View>
      )}
    </View>
  );
  return (
    <Pressable
      disabled={!onFocus && !onToggleControls}
      accessibilityRole={onFocus ? "button" : undefined}
      accessibilityLabel={onFocus ? `放大${label}` : label}
      onPress={onFocus ?? onToggleControls}
      style={[
        {
          backgroundColor: audioOnly
            ? "#ffffff"
            : mini
              ? "#202020"
              : videoTileBackground,
          borderWidth: mini ? 0 : 1,
          borderColor: audioOnly ? "#e8e8e8" : "#ffffff12",
          borderRadius: mini ? 0 : 10,
          overflow: "hidden",
        },
        style,
      ]}
    >
      {iosPIP ? (
        <View style={{ flex: 1 }}>
          {/* Keep AVKit's source mounted when the track is muted or replaced. */}
          <VideoTrack
            ref={videoRef}
            iosPIP={pipOptions}
            trackRef={
              !audioOnly && publication?.track
                ? {
                    participant: tile.participant,
                    publication,
                    source: publication.source,
                  }
                : undefined
            }
            style={{ position: "absolute", inset: 0 }}
            objectFit={objectFit}
            mirror={mirror}
          />
          {(audioOnly || !publication?.track) && (
            <View pointerEvents="none" style={{ flex: 1 }}>
              {audioOnly ? audioCard : videoPlaceholder}
            </View>
          )}
        </View>
      ) : audioOnly ? (
        <View style={{ flex: 1 }}>{audioCard}</View>
      ) : publication?.track ? (
        <VideoTrack
          ref={videoRef}
          iosPIP={iosPIP}
          trackRef={{
            participant: tile.participant,
            publication,
            source: publication.source,
          }}
          style={{ flex: 1 }}
          objectFit={objectFit}
          mirror={mirror}
        />
      ) : (
        videoPlaceholder
      )}
      {!audioOnly && (
        <View
          style={{
            position: "absolute",
            bottom: 6,
            left: 6,
            maxWidth: "90%",
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            backgroundColor: "#191919b3",
            borderRadius: 5,
            paddingHorizontal: 6,
            paddingVertical: 2,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: "white",
              fontSize: 11,
              lineHeight: 16,
            }}
          >
            {label}
          </Text>
          <SpeakingIndicator participant={tile.participant} visible={visible} />
        </View>
      )}
    </Pressable>
  );
}

export function RTCMediaView({
  media,
  session,
  onSharingChange,
  visible = true,
  mini = false,
  fullScreen = false,
  systemPiP = false,
  controlsVisible = false,
  mediaControls,
  onToggleControls,
  pictureInPictureScope,
}: {
  media: MobileRTCMedia;
  session?: RTCSession;
  onSharingChange?: (sharing: boolean) => void;
  visible?: boolean;
  mini?: boolean;
  fullScreen?: boolean;
  systemPiP?: boolean;
  controlsVisible?: boolean;
  mediaControls?: ReactNode;
  onToggleControls?: () => void;
  pictureInPictureScope?: string;
}) {
  useSyncExternalStore(media.subscribe, media.getSnapshot);
  const audioOnly = session?.media_mode === "audio";
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [stageSize, setStageSize] = useState<{
    width: number;
    height: number;
  }>();
  const [measuredWidth, setMeasuredWidth] = useState<number>();
  const contentWidth = measuredWidth ?? Math.max(1, width - gap * 2);
  const wide = contentWidth >= 760 - gap * 2;
  const participants = media.room
    ? [media.room.localParticipant, ...media.room.remoteParticipants.values()]
    : [];
  const [view, setView] = useState({ sessionID: "", ...initialView });
  const current = view.sessionID === session?.id ? view : initialView;
  const updateView = (changes: Partial<typeof initialView>) =>
    setView((previous) => ({
      ...(previous.sessionID === session?.id ? previous : initialView),
      ...changes,
      sessionID: session?.id ?? "",
    }));
  const options = {
    ...current,
    localIdentity: media.room?.localParticipant.identity,
    activeSpeaker: media.room?.activeSpeakers[0]?.identity,
    peopleLimit: wide ? 4 : 3,
  };
  const intended = rtcPresentationLayout(participants, options);
  const shareKey = intended.share?.key;
  if (shareKey !== current.selectedShare)
    updateView({
      selectedShare: shareKey,
      ...(!shareKey
        ? { pinnedCamera: undefined, peoplePage: 0, peopleHidden: false }
        : {}),
    });
  const shareReady = !!(
    intended.share && tilePublication(intended.share)?.track
  );
  const [presentingRoom, setPresentingRoom] = useState<string>();
  const loadedShare =
    shareKey && shareReady
      ? session?.id
      : !shareKey
        ? undefined
        : presentingRoom;
  if (loadedShare !== presentingRoom) setPresentingRoom(loadedShare);
  const waitingForShare =
    !!shareKey && !shareReady && presentingRoom !== session?.id;
  const pendingShares = waitingForShare
    ? intended.targets.filter((target) => target.source === "screen_share")
    : [];
  const layout = waitingForShare
    ? rtcPresentationLayout(participants, {
        ...options,
        galleryOnly: true,
        reservedRemoteVideos: pendingShares.filter(
          (target) => target.identity !== options.localIdentity,
        ).length,
      })
    : intended;
  const sharing = !!layout.share;
  useEffect(() => {
    onSharingChange?.(sharing);
  }, [sharing, onSharingChange]);
  // Only a miniature is a single surface. Keep the gallery, pin and page
  // unchanged when expanding the entire stage to full screen.
  const compact = mini || systemPiP;
  const remote = layout.grid.filter(
    (tile) => tile.participant.identity !== options.localIdentity,
  );
  const speaker = (tile: RTCVideoTile<Participant>) =>
    tile.participant.identity === options.activeSpeaker;
  const openMic = (tile: RTCVideoTile<Participant>) =>
    microphoneFor(tile.participant)?.isMuted === false;
  const camera = (tile: RTCVideoTile<Participant>) =>
    !audioOnly && !!tilePublication(tile);
  const mainTile =
    layout.focus ??
    (compact
      ? remote.find((tile) => speaker(tile) && camera(tile))
      : undefined) ??
    remote.find(camera) ??
    layout.grid.find(camera) ??
    layout.grid.find(speaker) ??
    remote.find(openMic) ??
    layout.grid.find(openMic) ??
    remote[0] ??
    layout.grid[0];
  const mainTarget = layout.targets.find(
    (target) =>
      target.identity === mainTile?.participant.identity &&
      target.source === mainTile.source,
  );
  const pipTrack = mainTile ? tilePublication(mainTile)?.track : undefined;
  const pipWidth = stageSize?.width ?? contentWidth;
  const pipHeight = stageSize?.height ?? (pipWidth * 9) / 16;
  useEffect(() => {
    if (!systemPiP || !visible || audioOnly) return;
    return observePictureInPictureVideo(pipTrack, {
      width: pipWidth,
      height: pipHeight,
    });
  }, [systemPiP, visible, audioOnly, pipTrack, pipWidth, pipHeight]);
  const targets = JSON.stringify([
    ...pendingShares,
    ...(compact
      ? mainTarget
        ? [{ ...mainTarget, quality: 2 }]
        : []
      : layout.targets),
  ]);
  const tiles = compact
    ? mainTile
      ? [mainTile]
      : []
    : layout.focus
      ? [layout.focus, ...layout.thumbnails]
      : layout.grid;
  const frames = rtcVideoStage(
    stageSize?.width ?? contentWidth,
    stageSize?.height ?? Math.max(120, (height ?? 800) * 0.6),
    tiles.length,
    !!layout.focus,
  );
  useEffect(() => {
    media.setVisibleVideos(visible ? JSON.parse(targets) : []);
  }, [targets, media, visible]);
  useEffect(() => () => media.setVisibleVideos([]), [media]);
  const memberNames = new Map(
    session?.members.map((m) => [participantID(m), m.name]),
  );
  const namesByIdentity = new Map(
    session?.connections.map((c) => [
      c.identity,
      memberNames.get(participantID(c)),
    ]),
  );
  const memberAvatars = new Map(
    session?.members.map((member) => [participantID(member), member.avatar]),
  );
  const avatarsByIdentity = new Map(
    session?.connections.map((connection) => [
      connection.identity,
      memberAvatars.get(participantID(connection)),
    ]),
  );
  const nameFor = (tile: RTCVideoTile<Participant>) =>
    namesByIdentity.get(tile.participant.identity) ||
    tile.participant.name ||
    "参会成员";
  const renderTile = (
    tile: RTCVideoTile<Participant>,
    style: StyleProp<ViewStyle>,
    onFocus?: () => void,
  ) => (
    <NativeVideoTile
      key={tile.key === mainTile?.key ? "primary-media" : tile.key}
      tile={tile}
      name={nameFor(tile)}
      avatar={avatarsByIdentity.get(tile.participant.identity)}
      audioOnly={audioOnly}
      visible={visible}
      mini={compact || (fullScreen && tiles.length === 1)}
      pictureInPictureScope={
        tile.key === mainTile?.key ? pictureInPictureScope : undefined
      }
      style={style}
      onFocus={onFocus}
      onToggleControls={mini ? undefined : onToggleControls}
    />
  );
  return (
    <View
      style={
        mini || fullScreen
          ? { flex: 1, minHeight: 0, backgroundColor: "#202020" }
          : {
              flex: 1,
              minHeight: 0,
              gap: 8,
              padding: 8,
              backgroundColor: audioOnly ? "#f5f5f5" : "#202020",
            }
      }
    >
      {!compact && intended.shares.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
          accessibilityLabel="共享内容"
        >
          {intended.shares.map((share) => (
            <XGUIButton
              key={share.key}
              size="mini"
              variant={share.key === shareKey ? "primary" : "secondary"}
              onPress={() =>
                updateView({
                  selectedShare: share.key,
                  pinnedCamera: undefined,
                  peoplePage: 0,
                })
              }
            >
              {nameFor(share)}的屏幕
            </XGUIButton>
          ))}
        </ScrollView>
      )}
      {!audioOnly &&
        !compact &&
        (layout.share ? (
          <View style={{ flexDirection: "row", gap: 8 }}>
            {layout.focus?.source === "camera" && (
              <XGUIButton
                size="mini"
                variant="secondary"
                onPress={() => updateView({ pinnedCamera: undefined })}
              >
                返回共享
              </XGUIButton>
            )}
            <XGUIButton
              size="mini"
              variant="secondary"
              onPress={() =>
                updateView({ peopleHidden: !current.peopleHidden })
              }
            >
              {current.peopleHidden ? "显示人物栏" : "隐藏人物栏"}
            </XGUIButton>
          </View>
        ) : (
          controlsVisible && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                current.speakerView ? "宫格视图" : "发言人视图"
              }
              onPress={() =>
                updateView({
                  speakerView: !current.speakerView,
                  page: 0,
                  peoplePage: 0,
                })
              }
              style={{
                position: "absolute",
                top: 8 + (fullScreen ? insets.top : 0),
                left: 8 + insets.left,
                zIndex: 3,
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: "#16161699",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {current.speakerView ? (
                <LayoutGrid size={21} color="white" />
              ) : (
                <PanelsTopLeft size={21} color="white" />
              )}
            </Pressable>
          )
        ))}
      {mini && !mainTile && (
        <Text style={{ color: "white", padding: 12 }}>等待视频画面…</Text>
      )}
      {waitingForShare && !mini && (
        <Text accessibilityLiveRegion="polite">正在加载共享画面…</Text>
      )}
      <View
        accessibilityLabel={layout.focus ? "发言人和参会成员" : "参会成员宫格"}
        onLayout={(event) => {
          const size = event.nativeEvent.layout;
          setMeasuredWidth(size.width || undefined);
          if (size.width > 0 && size.height > 0)
            setStageSize({ width: size.width, height: size.height });
        }}
        pointerEvents="box-none"
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          overflow: "hidden",
          zIndex: 2,
        }}
      >
        {!mini && onToggleControls && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              controlsVisible ? "隐藏会议控制" : "显示会议控制"
            }
            onPress={onToggleControls}
            style={{ position: "absolute", inset: 0, zIndex: 0 }}
          />
        )}
        {tiles.map((tile, index) =>
          renderTile(
            tile,
            compact || tiles.length === 1
              ? { position: "absolute", inset: 0 }
              : { position: "absolute", ...frames[index] },
            layout.share && index > 0
              ? () =>
                  updateView({
                    pinnedCamera:
                      tile.source === "screen_share"
                        ? undefined
                        : {
                            shareKey: layout.share!.key,
                            identity: tile.participant.identity,
                          },
                  })
              : undefined,
          ),
        )}
        {mediaControls}
      </View>
      {!compact &&
        layout.pages > 1 &&
        !(layout.share && current.peopleHidden) && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              paddingBottom: fullScreen ? insets.bottom : 0,
            }}
          >
            <XGUIButton
              size="mini"
              variant="secondary"
              style={{ backgroundColor: "#303030" }}
              textStyle={{ color: layout.page === 0 ? "#9a9a9a" : "#f5f5f5" }}
              disabled={layout.page === 0}
              onPress={() =>
                updateView(
                  layout.focus
                    ? { peoplePage: layout.page - 1 }
                    : { page: layout.page - 1 },
                )
              }
            >
              上一页
            </XGUIButton>
            <Text
              style={{
                color: "#bdbdbd",
                fontSize: 12,
                fontVariant: ["tabular-nums"],
              }}
            >
              {layout.page + 1} / {layout.pages}
            </Text>
            <XGUIButton
              size="mini"
              variant="secondary"
              style={{ backgroundColor: "#303030" }}
              textStyle={{
                color: layout.page + 1 >= layout.pages ? "#9a9a9a" : "#f5f5f5",
              }}
              disabled={layout.page + 1 >= layout.pages}
              onPress={() =>
                updateView(
                  layout.focus
                    ? { peoplePage: layout.page + 1 }
                    : { page: layout.page + 1 },
                )
              }
            >
              下一页
            </XGUIButton>
          </View>
        )}
    </View>
  );
}
