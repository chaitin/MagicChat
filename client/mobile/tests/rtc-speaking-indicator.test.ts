import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

for (const os of ["ios", "android"]) test(os + " volume animation follows measured levels without requiring a speaker change", async () => {
  const effects: (() => void | (() => void))[] = [], values: number[] = [];
  let tick = () => {}, cleared = false, nativeVolume = 0;
  const code = ts.transpileModule(readFileSync(new URL("../src/features/rtc/speaking-indicator.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports: any = {};
  runInNewContext(code, { exports,
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => { cleared = true; },
    require: (name: string) => {
      if (name === "@livekit/react-native") return { useTrackVolume: () => nativeVolume };
      if (name === "react") return { useEffect: (fn: () => void) => effects.push(fn), useState: (value: () => unknown) => [value()] };
      if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }), jsxs: (type: unknown, props: unknown) => ({ type, props }) };
      if (name === "react-native") return { Platform: { OS: os }, View: "View", Animated: {
        View: "AnimatedView", Value: class { interpolate() { return 0; } setValue(v: number) { values.push(v); } stopAnimation() {} },
        timing: (_value: unknown, options: { toValue: number }) => ({ start: () => values.push(options.toValue) }),
      } };
      throw new Error(name);
    },
  });
  const mic = { source: "microphone", isMuted: false };
  const participant = { audioLevel: 0.1, isSpeaking: true, isMicrophoneEnabled: true, audioTrackPublications: new Map([["mic", mic]]) };
  exports.SpeakingIndicator({ participant });
  const cleanup = effects[0]();
  participant.audioLevel = 0.8; tick();
  mic.isMuted = true; tick();
  assert.deepEqual(values, [Math.sqrt(0.1), Math.sqrt(0.8), 0]);
  mic.isMuted = false; participant.audioLevel = NaN; tick();
  assert.equal(exports.measuredAudioLevel(participant), 0);
  participant.audioLevel = 0.9; participant.isSpeaking = false; tick();
  assert.equal(values.at(-1), 0);
  cleanup?.();
  assert.equal(cleared, true);
  // Native PCM is measured even before the SFU changes its speaking flag.
  Object.assign(mic, { audioTrack: {} });
  participant.isSpeaking = false;
  nativeVolume = 0.36;
  exports.SpeakingIndicator({ participant });
  const stopNative = effects[1]();
  assert.equal(values.at(-1), 0.6);
  mic.isMuted = true; tick();
  assert.equal(values.at(-1), 0);
  stopNative?.();
  // The iOS renderer may be registered but not delivering PCM yet.
  mic.isMuted = false; participant.isSpeaking = true;
  participant.audioLevel = 0.25; nativeVolume = 0;
  exports.SpeakingIndicator({ participant });
  const stopFallback = effects[2]();
  assert.equal(values.at(-1), 0.5);
  participant.isMicrophoneEnabled = false; tick();
  assert.equal(values.at(-1), 0);
  stopFallback?.();
  participant.isMicrophoneEnabled = true;
  participant.isSpeaking = false;
  const sample: any = { type: "media-source", kind: "audio", audioLevel: 0.25, totalAudioEnergy: 0, totalSamplesDuration: 1 };
  const stats = new Map([["mic", sample], ["other", { ...sample, trackIdentifier: "other", audioLevel: 1 }]]);
  const track = { isLocal: true, mediaStreamTrack: { id: "local" }, getRTCStatsReport: async () => stats };
  Object.assign(mic, { audioTrack: track });
  exports.SpeakingIndicator({ participant });
  const stopStats = effects[3]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(values.at(-1), 0.5);
  delete sample.audioLevel;
  sample.totalAudioEnergy = 1; sample.totalSamplesDuration = 2;
  await tick();
  assert.equal(values.at(-1), 1);
  const pending = tick();
  mic.isMuted = true;
  await pending;
  assert.equal(values.at(-1), 0);
  mic.isMuted = false; sample.audioLevel = 1;
  const late = tick();
  stopStats?.();
  await late;
  assert.equal(values.at(-1), 0);
});
