import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { AudioFocusManager } from "../src/domain/audio/audio-focus.ts";
import { getVoiceRecordingFormat } from "../src/domain/audio/voice-recording-format.ts";

const source = ts.transpileModule(
  await readFile(
    new URL(
      "../src/features/conversation/voice/use-voice-message-recorder.ts",
      import.meta.url,
    ),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness(stop?: () => Promise<void>) {
  const focus = new AudioFocusManager();
  const permission = deferred<{ granted: boolean }>();
  const preparation = deferred<void>();
  let permissionRequested = false,
    preparationStarted = false;
  let now = 1000,
    recording = false,
    prepared = false,
    deleted = false;
  const modes: { allowsRecording: boolean }[] = [];
  let stopCount = 0;
  const nativeRecorder = {
    uri: "file:///recording.m4a",
    getStatus: () => ({
      canRecord: prepared,
      isRecording: recording,
      durationMillis: 1500,
      url: "file:///recording.m4a",
    }),
    prepareToRecordAsync: async () => {
      preparationStarted = true;
      await preparation.promise;
      prepared = true;
    },
    record: () => {
      recording = true;
    },
    stop: async () => {
      stopCount++;
      await stop?.();
      recording = false;
      prepared = false;
    },
  };
  const slots: any[] = [],
    cleanups: (() => void)[] = [];
  let cursor = 0;
  const exports: any = {};
  runInNewContext(source, {
    exports,
    setTimeout,
    clearTimeout,
    Error,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    require: (name: string) => {
      if (name === "react")
        return {
          useRef: (initial: unknown) =>
            (slots[cursor++] ??= { current: initial }),
          useState: (initial: unknown) => {
            const index = cursor++;
            if (!(index in slots)) slots[index] = initial;
            return [
              slots[index],
              (value: unknown) => {
                slots[index] = value;
              },
            ];
          },
          useCallback: (fn: unknown) => fn,
          useEffect: (fn: () => unknown, deps?: unknown[]) => {
            const index = cursor++;
            const old = slots[index];
            if (!old || !deps || deps.some((dep, i) => dep !== old[i])) {
              slots[index] = deps;
              effects.push(() => {
                const cleanup = fn();
                if (typeof cleanup === "function")
                  cleanups.push(cleanup as () => void);
              });
            }
          },
        };
      if (name === "@/domain/audio/audio-focus") return { audioFocus: focus };
      if (name === "expo-audio")
        return {
          AudioQuality: { MEDIUM: 1 },
          IOSOutputFormat: { MPEG4AAC: 1 },
          getRecordingPermissionsAsync: async () => ({
            granted: false,
            canAskAgain: true,
          }),
          requestRecordingPermissionsAsync: () => {
            permissionRequested = true;
            return permission.promise;
          },
          setAudioModeAsync: async (mode: { allowsRecording: boolean }) => {
            modes.push(mode);
          },
          useAudioRecorder: () => nativeRecorder,
          useAudioRecorderState: () => nativeRecorder.getStatus(),
          useAudioStream: () => ({
            stream: { start: async () => {}, stop() {} },
          }),
        };
      if (name === "expo-file-system")
        return {
          File: class {
            exists = !deleted;
            size = 512;
            delete() {
              deleted = true;
            }
          },
        };
      if (name === "react-native")
        return {
          Platform: { OS: "ios" },
          AppState: { currentState: "active" },
        };
      if (name === "@/domain/audio/voice-recording-format")
        return { getVoiceRecordingFormat };
      if (name === "@/domain/audio/pcm-audio") return {};
      if (name.endsWith("voice-message-player-state"))
        return { stopActiveVoicePlayback() {} };
      if (name === "@/realtime/asr-realtime-client")
        return {
          buildASRWebSocketUrl: () => "wss://test",
          ASRRealtimeClient: class {
            constructor() {
              throw new Error("ASR unavailable");
            }
          },
        };
      throw new Error(name);
    },
  });
  const effects: (() => void)[] = [];
  function render() {
    cursor = 0;
    const value = exports.useVoiceMessageRecorder({
      serverUrl: "https://chat.test",
    });
    for (const effect of effects.splice(0)) effect();
    return value;
  }
  const api = render();
  let completed: any;
  return {
    api,
    completed: () => completed,
    finish: async () => {
      completed = await api.finishRecording("voice");
      return completed;
    },
    render,
    focus,
    permission,
    preparation,
    modes,
    advance: () => {
      now += 1500;
    },
    permissionRequested: () => permissionRequested,
    preparationStarted: () => preparationStarted,
    deleted: () => deleted,
    isRecording: () => recording,
    stopCount: () => stopCount,
    cleanup: async () => {
      for (const cleanup of cleanups) cleanup();
      await Promise.resolve();
    },
  };
}
async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(check());
}

test("previewing a completed recording keeps its file and sendable state", async () => {
  const h = harness();
  try {
    h.permission.resolve({ granted: true });
    h.preparation.resolve();
    await h.api.startRecording();
    h.advance();
    await h.finish();
    const completed = h.render();
    assert.equal(completed.status, "recorded");
    const playback = await h.focus.acquire("playback", async () => {});
    const preview = h.render();
    assert.equal(preview.status, "recorded");
    assert.ok(h.completed()?.upload.uri);
    assert.equal(h.api.transcriptionError(), "");
    assert.equal(h.deleted(), false);
    playback.release();
  } finally {
    await h.cleanup();
  }
});

for (const outcome of ["granted", "denied", "error", "prepared"])
  test(`cancelled preparation releases recording focus (${outcome})`, async () => {
    const h = harness();
    try {
      const starting = h.api.startRecording();
      await until(h.permissionRequested);
      if (outcome === "prepared") {
        h.permission.resolve({ granted: true });
        await until(h.preparationStarted);
      }
      h.api.resetRecording();
      if (outcome === "error")
        h.permission.reject(new Error("permission interrupted"));
      else h.permission.resolve({ granted: outcome !== "denied" });
      h.preparation.resolve();
      await starting;
      assert.equal(h.render().status, "idle");
      const playback = await h.focus.acquire("playback", async () => {});
      assert.equal(playback.current(), true);
      playback.release();
    } finally {
      await h.cleanup();
    }
  });

test("a call still interrupts active recording and releases the microphone", async () => {
  const h = harness();
  try {
    h.permission.resolve({ granted: true });
    h.preparation.resolve();
    await h.api.startRecording();
    assert.equal(h.render().status, "recording");
    const call = await h.focus.acquire("call", async () => {});
    assert.equal(h.render().status, "idle");
    assert.equal(h.deleted(), true);
    assert.equal(call.current(), true);
    call.release();
  } finally {
    await h.cleanup();
  }
});

for (const reset of [false, true])
  test(`call focus waits for in-flight recording shutdown (reset=${reset})`, async () => {
    const stopping = deferred<void>();
    const h = harness(() => stopping.promise);
    let call: Awaited<ReturnType<AudioFocusManager["acquire"]>> | undefined;
    try {
      h.permission.resolve({ granted: true });
      h.preparation.resolve();
      await h.api.startRecording();
      h.advance();
      const stopped = h.finish();
      await until(() => h.stopCount() === 1);
      if (reset) h.api.resetRecording();
      assert.equal(h.render().status, reset ? "idle" : "processing");
      const acquiring = h.focus
        .acquire("call", async () => {})
        .then((lease) => {
          assert.equal(
            h.isRecording(),
            false,
            "call acquired focus before microphone stopped",
          );
          call = lease;
          return lease;
        });
      // Observe the settled acquisition without allowing an unhandled rejection
      // to hide the failure when testing the original implementation.
      void acquiring.catch(() => {});
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(call, undefined);
      assert.equal(h.isRecording(), true);
      stopping.resolve();
      await stopped;
      await acquiring;
      assert.equal(call?.current(), true);
      assert.equal(h.stopCount(), 1);
      const completed = h.render();
      assert.equal(completed.status, reset ? "idle" : "recorded");
      assert.equal(Boolean(h.completed()), !reset);
      assert.equal(h.deleted(), reset);
    } finally {
      stopping.resolve();
      call?.release();
      await h.cleanup();
    }
  });

test("a released recording cleanup cannot interrupt the next recording gesture", async () => {
  const h = harness();
  try {
    h.permission.resolve({ granted: true });
    h.preparation.resolve();
    await h.api.startRecording();
    h.advance();
    await h.finish();
    assert.equal(h.render().status, "recorded");
    await h.api.startRecording();
    assert.equal(h.render().status, "recording");
    await h.finish();
  } finally {
    await h.cleanup();
  }
});

test("failed recorder shutdown cannot hand an active microphone to a call", async () => {
  const stopping = deferred<void>();
  const h = harness(() => stopping.promise);
  try {
    h.permission.resolve({ granted: true });
    h.preparation.resolve();
    await h.api.startRecording();
    h.advance();
    const stopped = h.finish();
    await until(() => h.stopCount() === 1);
    const acquiring = h.focus.acquire("call", async () => {});
    const rejected = assert.rejects(acquiring, /native stop failed/);
    await new Promise((resolve) => setImmediate(resolve));
    stopping.reject(new Error("native stop failed"));
    await stopped;
    await rejected;
    assert.equal(h.isRecording(), true);
    assert.equal(h.focus.callActive(), false);
  } finally {
    await h.cleanup();
  }
});
