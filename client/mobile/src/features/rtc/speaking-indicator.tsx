import { useEffect, useState } from "react";
import { Animated, View } from "react-native";
import type { Participant } from "livekit-client";
import { useTrackVolume } from "@livekit/react-native";

/** Read LiveKit's measured level; muted and silent participants stay still. */
export function measuredAudioLevel(participant?: Participant) {
  const level = participant?.audioLevel ?? 0;
  if (!participant || participant.isSpeaking === false || participant.isMicrophoneEnabled === false || !Number.isFinite(level)) return 0;
  if (participant.audioTrackPublications && ![...participant.audioTrackPublications.values()].some((p) => p.source === "microphone" && !p.isMuted)) return 0;
  return Math.max(0, Math.min(1, level));
}

export function SpeakingIndicator({ participant, visible = true }: { participant?: Participant; visible?: boolean }) {
  const microphone = [...(participant?.audioTrackPublications?.values() ?? [])].find((p) => p.source === "microphone");
  const track = visible && !microphone?.isMuted ? microphone?.audioTrack : undefined;
  const volume = useTrackVolume(track && participant && microphone
    ? { participant, publication: microphone, source: microphone.source } : undefined);
  const [level] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible || !participant) { level.setValue(0); return; }
    let last = -1, disposed = false, pending = false;
    let previous: { energy: number; duration: number } | undefined;
    const enabled = () => !!track && microphone?.audioTrack === track && !microphone.isMuted && participant.isMicrophoneEnabled !== false;
    const display = (sample: number) => {
      const next = Math.sqrt(Math.min(1, Math.max(0, sample)));
      if (Math.abs(next - last) < 0.01) return;
      last = next;
      // PCM samples can arrive faster than a timing animation can finish.
      level.setValue(next);
    };
    // A native audio engine can bypass LiveKit's PCM renderer. Sample
    // only this microphone's sender, never a remote or screen-share track.
    const useStats = track?.isLocal && !(volume > 0);
    const update = async () => {
      const fallback = measuredAudioLevel(participant);
      if (!enabled()) { display(fallback); return; }
      if (!useStats || !track) { display(Number.isFinite(volume) && volume > 0 ? volume : fallback); return; }
      if (pending) return;
      pending = true;
      let sample = fallback;
      try {
        const report = await track.getRTCStatsReport();
        report?.forEach((stat) => {
          if (stat.type !== "media-source" || stat.kind !== "audio" ||
              (stat.trackIdentifier && stat.trackIdentifier !== track.mediaStreamTrack.id)) return;
          const { audioLevel, totalAudioEnergy: energy, totalSamplesDuration: duration } = stat;
          if (Number.isFinite(audioLevel)) sample = audioLevel;
          if (!Number.isFinite(energy) || !Number.isFinite(duration)) return;
          if (!Number.isFinite(audioLevel) && previous && duration > previous.duration && energy >= previous.energy)
            sample = Math.sqrt((energy - previous.energy) / (duration - previous.duration));
          previous = { energy, duration };
        });
      } catch { /* Sender may be replaced during reconnect. */ }
      finally { pending = false; }
      if (!disposed) display(enabled() ? sample : 0);
    };
    void update();
    const timer = setInterval(update, useStats ? 200 : 100);
    return () => { disposed = true; clearInterval(timer); };
  }, [level, participant, visible, microphone, track, volume]);
  return <View accessibilityLabel="实时语音音量" style={{ width: 16, height: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 }}>
    {[0.65, 1, 0.8].map((weight, index) => <Animated.View key={index} style={{ width: 3, height: 14, borderRadius: 2, backgroundColor: "#16a085",
      opacity: level.interpolate({ inputRange: [0, 0.02, 1], outputRange: [0.4, 0.8, 1], extrapolate: "clamp" }),
      transform: [{ scaleY: level.interpolate({ inputRange: [0, 1], outputRange: [0.12, weight], extrapolate: "clamp" }) }] }} />)}
  </View>;
}
