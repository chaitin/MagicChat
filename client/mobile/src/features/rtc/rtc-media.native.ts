import type { RemoteParticipant } from "livekit-client";
import {
  applyRTCSubscriptions,
  type RTCVideoTarget,
  applyRTCAudioSubscriptions,
  rtcCameraPublishOptions,
  rtcMicrophonePublishOptions,
  RTCAudioSubscriptions,
} from "@/domain/rtc/rtc-subscriptions";
import {
  rtcMediaFailure,
  rtcSDKConnectOptions,
  rtcSDKReconnectPolicy,
  type RTCMediaEvent,
} from "@/domain/rtc/rtc-media-recovery";
import { audioFocus, type AudioFocusLease } from "@/domain/audio/audio-focus";
import { requireOptionalNativeModule } from "expo-modules-core";
import {
  AudioSession,
  AudioDeviceModule,
  AudioEngineMuteMode,
  AndroidAudioTypePresets,
  registerGlobals,
  setupIOSAudioManagement,
  type AppleAudioConfiguration,
} from "@livekit/react-native";
import { mediaDevices, permissions } from "@livekit/react-native-webrtc";
import * as Crypto from "expo-crypto";
import { Room, RoomEvent, Track } from "livekit-client";
import { AppRegistry, Platform } from "react-native";
import type { RTCJoinResult, RTCMediaPort } from "@/adapters/sdk/meetings";

if (!globalThis.crypto?.getRandomValues)
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      ...globalThis.crypto,
      getRandomValues: Crypto.getRandomValues,
      randomUUID: Crypto.randomUUID,
    },
  });
registerGlobals();

const cameraResolution = { width: 640, height: 360, frameRate: 15 };

function iosMeetingAudioPolicy(speaker: boolean) {
  const recording: AppleAudioConfiguration = {
    audioCategory: "playAndRecord",
    audioMode: speaker ? "videoChat" : "voiceChat",
    audioCategoryOptions: [
      "allowBluetooth",
      "allowBluetoothA2DP",
      "allowAirPlay",
      ...(speaker ? ["defaultToSpeaker" as const] : []),
    ],
  };
  const playout: AppleAudioConfiguration = {
    ...recording,
    audioMode: "default",
  };
  return {
    recording,
    recordingWithoutVoiceProcessing: playout,
    playout,
    deactivateOnStop: true,
  };
}

// Register once across Fast Refresh. The native foreground call service owns
// this task's lifetime and finishes it when the call service stops.
const backgroundRuntime = globalThis as typeof globalThis & {
  __magicChatCallTaskRegistered?: boolean;
};
if (
  Platform.OS === "android" &&
  !backgroundRuntime.__magicChatCallTaskRegistered
) {
  AppRegistry.registerHeadlessTask(
    "MagicChatOngoingCall",
    () => () => new Promise<void>(() => {}),
  );
  backgroundRuntime.__magicChatCallTaskRegistered = true;
}

export class MobileRTCMedia implements RTCMediaPort {
  supportsScreenShare = () => Platform.OS === "android";
  private onScreenShareChange?: (enabled: boolean) => void;
  private focus: AudioFocusLease | undefined;
  private meetingAudio = false;
  private previousMuteMode?: AudioEngineMuteMode;
  private disconnecting: Promise<void> | undefined;
  private cameraQueue = Promise.resolve();
  private switchingCamera: Promise<void> | undefined;
  private cameraIntent = 0;
  private microphoneIntent = 0;
  private connectionGeneration = 0;
  private routeGeneration = 0;
  private visibleVideos: (string | RTCVideoTarget)[] = [];
  private mainVideo: string | undefined;
  private subscriptionsReady = false;
  private audioParticipants: RemoteParticipant[] = [];
  private audioPolicy = new RTCAudioSubscriptions(() =>
    this.updateAudioSubscriptions(),
  );
  room: Room | null = null;
  private listeners = new Set<() => void>();
  private revision = 0;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getSnapshot = () => this.revision;
  needsAudioGesture = () => false;
  async resumeAudio() {}
  private changed = () => {
    this.updateSubscriptions();
    this.notifyChanged();
  };
  private notifyChanged = () => {
    this.revision++;
    this.listeners.forEach((fn) => fn());
  };
  async requestPermissions(video: boolean) {
    if (Platform.OS === "android") {
      const system = requireOptionalNativeModule<{
        requestDesktopAudioDockPermissionAsync?: () => Promise<boolean>;
      }>("MagicChatRTCSystem");
      await system?.requestDesktopAudioDockPermissionAsync?.();
    }
    // Permission checks must not open and immediately release a second
    // camera/microphone session just before LiveKit starts its own capture.
    if (
      !(await permissions.request({ name: "microphone" })) ||
      (video && !(await permissions.request({ name: "camera" })))
    ) {
      throw Object.assign(new Error("NotAllowedError"), {
        name: "NotAllowedError",
      });
    }
  }
  async connect(
    result: RTCJoinResult,
    onDisconnect: () => void,
    onStateChange?: (event: RTCMediaEvent) => void,
    onScreenShareChange?: (enabled: boolean) => void,
  ) {
    const closing = this.disconnect();
    const generation = this.connectionGeneration;
    await closing;
    if (generation !== this.connectionGeneration)
      throw rtcMediaFailure({ reasonName: "Cancelled" });
    let established = false;
    let ownedFocus: AudioFocusLease | undefined;
    const focus = await audioFocus.acquire("call", async () => {
      // disconnectMedia clears this.focus before awaiting native teardown.
      // A replacement owner must still wait for that teardown, including its
      // global AudioSession stop and iOS policy restoration.
      await this.disconnecting;
      if (ownedFocus && this.focus === ownedFocus) await this.disconnect();
    });
    ownedFocus = focus;
    if (generation !== this.connectionGeneration) {
      focus.release();
      throw rtcMediaFailure({ reasonName: "Cancelled" });
    }
    this.focus = focus;
    const iosMeeting =
      Platform.OS === "ios" && result.snapshot.kind === "meeting";
    const iosVideoMeeting =
      iosMeeting && result.snapshot.media_mode === "video";
    try {
      await focus.run(async () => {
        const videoMeeting =
          result.snapshot.kind === "meeting" &&
          result.snapshot.media_mode === "video";
        await AudioSession.configureAudio({
          android: { audioTypeOptions: AndroidAudioTypePresets.communication },
          ios: { defaultOutput: videoMeeting ? "speaker" : "earpiece" },
        });
        // AVKit also presents audio meetings using the video-call PiP API.
        // Keep a duplex session eligible even when the user joins muted.
        if (iosMeeting) {
          const policy = iosMeetingAudioPolicy(videoMeeting);
          // Otherwise LiveKit changes to playback/mixWithOthers when a remote
          // track starts while muted. Keep the meeting eligible for AVKit.
          setupIOSAudioManagement(videoMeeting, policy);
          this.meetingAudio = true;
          // In voice-processing mute mode the input engine can keep recording
          // silent samples across mutes. Reopen input on unmute in meetings.
          const mode = AudioDeviceModule.getMuteMode();
          if (iosVideoMeeting && mode === AudioEngineMuteMode.VoiceProcessing) {
            this.previousMuteMode = mode;
            await AudioDeviceModule.setMuteMode(
              AudioEngineMuteMode.RestartEngine,
            );
          }
          await AudioSession.setAppleAudioConfiguration(policy.recording);
        }
        await AudioSession.startAudioSession();
      });
      if (!focus.current() || generation !== this.connectionGeneration)
        throw rtcMediaFailure({ reasonName: "Cancelled" });
      const room = new Room({
        // Keep the same layers and bitrate budget, but avoid the iOS hardware
        // H.264 simulcast encoder for video meetings.
        publishDefaults: iosVideoMeeting
          ? { ...rtcCameraPublishOptions(), videoCodec: "vp8" }
          : rtcCameraPublishOptions(),
        reconnectPolicy: rtcSDKReconnectPolicy,
        adaptiveStream: true,
        dynacast: true,
        videoCaptureDefaults: {
          resolution: cameraResolution,
        },
      });
      this.subscriptionsReady = false;
      this.audioPolicy = new RTCAudioSubscriptions(() =>
        this.updateAudioSubscriptions(),
      );
      this.room = room;
      this.onScreenShareChange = onScreenShareChange;
      for (const event of [
        RoomEvent.LocalTrackPublished,
        RoomEvent.LocalTrackUnpublished,
      ]) {
        room.on(event, () => {
          if (this.room === room)
            this.onScreenShareChange?.(this.isScreenSharing());
        });
      }

      let notifiedSpeakers: string[] = [];
      room.on(RoomEvent.ActiveSpeakersChanged, () => {
        if (this.room !== room) return;
        const speakers = room.activeSpeakers ?? [];
        const identities = speakers.map((p) => p.identity);
        if (
          identities.length === notifiedSpeakers.length &&
          identities.every((id, i) => id === notifiedSpeakers[i])
        )
          return;
        notifiedSpeakers = identities;
        this.updateAudioSubscriptions();
        this.notifyChanged();
      });
      for (const event of [
        RoomEvent.ParticipantConnected,
        RoomEvent.ParticipantDisconnected,
        RoomEvent.TrackPublished,
        RoomEvent.TrackUnpublished,
        RoomEvent.ParticipantPermissionsChanged,
        RoomEvent.TrackSubscribed,
        RoomEvent.TrackUnsubscribed,
        RoomEvent.TrackMuted,
        RoomEvent.TrackUnmuted,
        RoomEvent.LocalTrackPublished,
        RoomEvent.LocalTrackUnpublished,
        RoomEvent.Reconnecting,
        RoomEvent.Reconnected,
      ])
        room.on(event, this.changed);
      room.on(RoomEvent.Reconnecting, () => {
        if (this.room === room && established) onStateChange?.("reconnecting");
      });
      room.on(RoomEvent.SignalReconnecting, () => {
        if (this.room === room && established) onStateChange?.("reconnecting");
      });
      room.on(RoomEvent.Reconnected, () => {
        if (this.room === room && established) onStateChange?.("reconnected");
      });
      room.on(RoomEvent.Disconnected, () => {
        if (this.room === room && established) {
          onDisconnect();
          void this.disconnect().catch(() => undefined);
        }
      });
      await room.connect(
        result.livekit_url,
        result.token!,
        rtcSDKConnectOptions(result),
      );
      if (this.room !== room || generation !== this.connectionGeneration)
        throw rtcMediaFailure({ reasonName: "Cancelled" });
      established = true;
      this.subscriptionsReady = true;
      this.changed();
    } catch (error) {
      if (generation === this.connectionGeneration) await this.disconnect();
      throw error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string"
        ? error
        : rtcMediaFailure(error);
    }
  }
  async disconnect() {
    this.audioPolicy.clear();
    this.connectionGeneration++;
    if (this.disconnecting) return this.disconnecting;
    this.disconnecting = this.disconnectMedia().finally(() => {
      this.disconnecting = undefined;
    });
    return this.disconnecting;
  }
  private async disconnectMedia() {
    this.audioParticipants = [];
    const focus = this.focus;
    this.focus = undefined;
    const room = this.room;
    this.room = null;
    this.onScreenShareChange = undefined;
    const localTracks = [
      ...(room?.localParticipant.trackPublications?.values() ?? []),
    ].flatMap((publication) => (publication.track ? [publication.track] : []));
    try {
      if (room) {
        room.removeAllListeners();
        await room.disconnect(true);
      }
    } catch (error) {
      // A rejected SDK shutdown must not leave local capture running.
      localTracks.forEach((track) => track.stop());
      throw error;
    } finally {
      try {
        if (focus) await AudioSession.stopAudioSession();
      } finally {
        try {
          if (this.meetingAudio) {
            this.meetingAudio = false;
            setupIOSAudioManagement();
            const mode = this.previousMuteMode;
            this.previousMuteMode = undefined;
            if (mode !== undefined) await AudioDeviceModule.setMuteMode(mode);
          }
        } finally {
          focus?.release();
          this.changed();
        }
      }
    }
  }

  async microphone(enabled: boolean) {
    const room = this.room;
    const focus = this.focus;
    const intent = ++this.microphoneIntent;
    if (!room || !focus?.current()) return;
    // Muting releases capture and does not configure audio focus. Do not queue
    // it behind an unrelated camera publication or an unanswered native picker.
    if (!enabled) {
      await room.localParticipant.setMicrophoneEnabled(false);
      this.changed();
      return;
    }
    await focus.run(async () => {
      if (this.room !== room || intent !== this.microphoneIntent) return;
      await room?.localParticipant.setMicrophoneEnabled(
        enabled,
        undefined,
        rtcMicrophonePublishOptions(),
      );
      if (this.room !== room || intent !== this.microphoneIntent)
        await room.localParticipant.setMicrophoneEnabled(false);
    });
    this.changed();
  }
  async camera(enabled: boolean) {
    this.cameraIntent++;
    const room = this.room;
    this.cameraQueue = this.cameraQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.room !== room) return;
        await this.focus?.run(async () => {
          await room?.localParticipant.setCameraEnabled(enabled);
        });
        this.changed();
      });
    await this.cameraQueue;
  }
  async switchCamera() {
    if (this.switchingCamera) return this.switchingCamera;
    const room = this.room;
    const focus = this.focus;
    if (!room || !focus?.current()) return;
    const local = room.localParticipant;
    const publication = local.getTrackPublication(Track.Source.Camera);
    const track = publication?.videoTrack;
    if (
      !track ||
      !local.isCameraEnabled ||
      publication.isMuted ||
      track.isMuted
    )
      return;
    const intent = this.cameraIntent;
    const source = track.mediaStreamTrack;
    const current = () =>
      this.room === room &&
      focus.current() &&
      intent === this.cameraIntent &&
      room.localParticipant === local &&
      local.isCameraEnabled &&
      !publication.isMuted &&
      !track.isMuted &&
      local.getTrackPublication(Track.Source.Camera)?.videoTrack === track;
    this.cameraQueue = this.cameraQueue
      .catch(() => undefined)
      .then(async () => {
        await focus.run(async () => {
          if (
            !current() ||
            track.mediaStreamTrack !== source ||
            source.readyState === "ended"
          )
            return;
          const facingMode =
            source.getSettings().facingMode === "environment"
              ? "user"
              : "environment";
          const devices = (await mediaDevices.enumerateDevices()) as {
            kind: string;
            facing: string;
            deviceId: string;
          }[];
          if (
            !current() ||
            track.mediaStreamTrack !== source ||
            source.readyState !== "live"
          )
            return;
          const device = devices.find(
            (d) =>
              d.kind === "videoinput" &&
              d.facing === (facingMode === "user" ? "front" : "environment"),
          );
          if (!device) throw new Error("没有可切换的摄像头");
          // The native SDK patches switch the existing capturer in place,
          // keeping the preview, publication, sender and room intact.
          try {
            await track.restartTrack({
              deviceId: device.deviceId,
              facingMode,
              resolution: cameraResolution,
            });
            if (!current()) return;
            const settings = track.mediaStreamTrack.getSettings();
            if (
              settings.facingMode !== facingMode ||
              (settings.deviceId && settings.deviceId !== device.deviceId)
            )
              throw new Error("摄像头方向未改变");
          } finally {
            if (this.room === room) this.changed();
          }
        });
      });
    const switching = this.cameraQueue;
    this.switchingCamera = switching;
    try {
      await switching;
    } finally {
      if (this.switchingCamera === switching) this.switchingCamera = undefined;
    }
  }
  isScreenSharing() {
    return this.room?.localParticipant.isScreenShareEnabled ?? false;
  }
  async screenAudioAllowed(allowed: boolean) {
    if (allowed) return;
    const local = this.room?.localParticipant;
    const track = local?.getTrackPublication(
      Track.Source.ScreenShareAudio,
    )?.track;
    track?.stop();
    if (track) await local!.unpublishTrack(track, true);
  }
  async screen(enabled: boolean) {
    if (!this.supportsScreenShare())
      throw new Error("当前客户端暂不支持发起屏幕共享");
    const room = this.room;
    const generation = this.connectionGeneration;
    if (!room) return;
    try {
      // Android offers app-window selection on supported system versions.
      // Keep shared audio separate from the meeting microphone.
      await room.localParticipant.setScreenShareEnabled(enabled, {
        audio: false,
      });
    } catch (error) {
      if (
        enabled &&
        error &&
        typeof error === "object" &&
        "name" in error &&
        (error.name === "NotAllowedError" ||
          ((error.name === "Error" || error.name === "DOMException") &&
            "message" in error &&
            error.message === "NotAllowedError"))
      ) {
        // LiveKit's Android WebRTC wrapper keeps the message but drops the native code.
        if (this.room === room) this.onScreenShareChange?.(false);
        return;
      }
      throw error;
    }
    if (generation !== this.connectionGeneration || this.room !== room) {
      if (enabled) await room.localParticipant.setScreenShareEnabled(false);
      return;
    }
    this.onScreenShareChange?.(this.isScreenSharing());
    this.changed();
  }
  setVisibleVideos(
    identities: (string | RTCVideoTarget)[],
    mainVideo?: string,
  ) {
    this.mainVideo = mainVideo;
    this.visibleVideos = identities.map((target) =>
      typeof target === "string" ? target : { ...target },
    );
    this.updateSubscriptions();
  }
  private updateAudioSubscriptions() {
    const room = this.room;
    if (
      !this.subscriptionsReady ||
      !room ||
      room.localParticipant?.permissions?.canSubscribe === false
    ) {
      this.audioPolicy.clear();
      return;
    }
    applyRTCAudioSubscriptions(
      this.audioParticipants,
      this.audioPolicy.select(
        this.audioParticipants,
        room.activeSpeakers ?? [],
      ),
    );
  }
  private updateSubscriptions() {
    const participants = this.room
      ? [...this.room.remoteParticipants.values()]
      : [];

    if (
      !this.subscriptionsReady ||
      !this.room ||
      this.room.localParticipant?.permissions?.canSubscribe === false
    ) {
      this.audioPolicy.clear();
      return;
    }
    this.audioParticipants = participants;
    applyRTCSubscriptions(
      participants,
      this.visibleVideos,
      9,
      this.audioPolicy.select(participants, this.room.activeSpeakers ?? []),
      this.mainVideo,
    );
  }
  async speaker(enabled: boolean) {
    const room = this.room;
    if (!room) return;
    const generation = this.connectionGeneration;
    const route = ++this.routeGeneration;
    if (Platform.OS === "ios" && this.meetingAudio) {
      const focus = this.focus;
      const current = () =>
        this.room === room &&
        this.connectionGeneration === generation &&
        this.routeGeneration === route &&
        focus?.current();
      await focus?.run(async () => {
        if (!current()) return;
        await AudioSession.configureAudio({
          ios: { defaultOutput: enabled ? "speaker" : "earpiece" },
        });
        if (!current()) return;
        const policy = iosMeetingAudioPolicy(enabled);
        // Update the installed native policy without replacing audio management
        // mid-call. Future engine changes must retain this routing preference.
        AudioDeviceModule.setAutomaticAudioSessionConfiguration(policy);
        const config =
          AudioDeviceModule.isRecording() &&
          AudioDeviceModule.isVoiceProcessingEnabled()
            ? policy.recording
            : policy.playout;
        await AudioSession.setAppleAudioConfiguration(config);
        if (!current()) return;
        await AudioSession.selectAudioOutput(
          enabled ? "force_speaker" : "default",
        );
      });
      return;
    }
    if (Platform.OS === "android") {
      const system = requireOptionalNativeModule<{
        setSpeakerAsync?(enabled: boolean): Promise<boolean>;
      }>("MagicChatRTCSystem");
      const selected = await system
        ?.setSpeakerAsync?.(enabled)
        .catch(() => false);
      if (
        this.room !== room ||
        this.connectionGeneration !== generation ||
        this.routeGeneration !== route
      )
        return;
      if (selected) return;
    }

    await AudioSession.selectAudioOutput(
      Platform.OS === "ios"
        ? enabled
          ? "force_speaker"
          : "default"
        : enabled
          ? "speaker"
          : "earpiece",
    );
  }
}
