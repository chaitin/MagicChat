import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { AudioFocusManager } from "../src/domain/audio/audio-focus.ts";

const source = ts.transpileModule(
  await readFile(
    new URL(
      "../src/infrastructure/audio/use-video-audio-focus.ts",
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
const flush = () => new Promise((resolve) => setImmediate(resolve));
function harness(
  focus = new AudioFocusManager(),
  options: { initialMuted?: boolean; delayedMuteEvents?: boolean } = {},
) {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const pendingMuteEvents: (() => void)[] = [];
  const emit = (name: string, value: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(value);
  };
  let pauses = 0,
    muted = options.initialMuted ?? false;
  const player = {
    playing: false,
    get muted() {
      return muted;
    },
    set muted(value: boolean) {
      if (muted === value) return;
      const oldMuted = muted;
      muted = value;
      const event = () => emit("mutedChange", { muted: value, oldMuted });
      if (options.delayedMuteEvents) pendingMuteEvents.push(event);
      else event();
    },
    pause: () => {
      pauses++;
      player.playing = false;
      emit("playingChange", { isPlaying: false });
    },
    play: () => {
      player.playing = true;
      emit("playingChange", { isPlaying: true });
    },
    addListener: (name: string, callback: (event: any) => void) => {
      const current = listeners.get(name) ?? new Set();
      listeners.set(name, current);
      current.add(callback);
      return {
        remove() {
          current.delete(callback);
        },
      };
    },
  };
  const effects: (() => void | (() => void))[] = [];
  const exports: any = {};
  runInNewContext(source, {
    exports,
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return {
          useSyncExternalStore: (
            _subscribe: unknown,
            snapshot: () => unknown,
          ) => snapshot(),
          useEffect: (fn: () => void) => effects.push(fn),
        };
      if (name === "@/domain/audio/audio-focus") return { audioFocus: focus };
      throw new Error(name);
    },
  });
  exports.useVideoAudioFocus(player);
  const cleanups = effects.map((fn) => fn());
  return {
    player,
    focus,
    deliverMuteEvents: () => {
      for (const event of pendingMuteEvents.splice(0)) event();
    },
    pauses: () => pauses,
    cleanup: () => {
      for (const cleanup of cleanups) if (cleanup) cleanup();
    },
  };
}
test("video resumes and replays with one Play action after releasing its own focus", async () => {
  const h = harness();
  try {
    h.player.play();
    await flush();
    assert.equal(h.player.playing, true);
    assert.equal(h.player.muted, false);
    for (let i = 0; i < 3; i++) {
      h.player.pause();
      const pauses = h.pauses();
      h.player.play();
      await flush();
      assert.equal(h.player.playing, true);
      assert.equal(h.player.muted, false);
      assert.equal(h.pauses(), pauses);
    }
  } finally {
    h.cleanup();
  }
});
test("another player still pauses and mutes the previous video", async () => {
  const focus = new AudioFocusManager();
  const first = harness(focus),
    second = harness(focus);
  try {
    first.player.play();
    await flush();
    second.player.play();
    await flush();
    assert.equal(first.player.playing, false);
    assert.equal(first.player.muted, true);
    assert.equal(second.player.playing, true);
    assert.equal(second.player.muted, false);
    first.player.play();
    await flush();
    assert.equal(second.player.playing, false);
    assert.equal(first.player.playing, true);
  } finally {
    first.cleanup();
    second.cleanup();
  }
});
test("an active call still interrupts video and blocks a new playback attempt", async () => {
  const h = harness();
  try {
    h.player.play();
    await flush();
    const call = await h.focus.acquire("call", async () => {});
    assert.equal(h.player.playing, false);
    assert.equal(h.player.muted, true);
    h.player.play();
    await flush();
    assert.equal(h.player.playing, false);
    assert.equal(call.current(), true);
    call.release();
    h.player.play();
    await flush();
    assert.equal(h.player.playing, true);
    assert.equal(h.player.muted, false);
  } finally {
    h.cleanup();
  }
});
test("disposing video while focus is pending never unmutes the released player", async () => {
  const focus = new AudioFocusManager();
  let release!: () => void;
  await focus.acquire(
    "playback",
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const h = harness(focus);
  h.player.play();
  await flush();
  h.cleanup();
  release();
  await flush();
  assert.equal(h.player.muted, true);
});

for (const delayedMuteEvents of [false, true])
  test(`mute preference survives pause, resume, replay and user unmute (delayed=${delayedMuteEvents})`, async () => {
    const h = harness(undefined, { delayedMuteEvents });
    try {
      h.player.play();
      await flush();
      h.deliverMuteEvents();
      h.player.muted = true;
      h.deliverMuteEvents();
      for (let i = 0; i < 3; i++) {
        h.player.pause();
        h.player.play();
        await flush();
        h.deliverMuteEvents();
        assert.equal(h.player.playing, true);
        assert.equal(h.player.muted, true, "resume overrode user mute");
      }
      h.player.pause();
      h.player.muted = false;
      h.deliverMuteEvents();
      h.player.play();
      await flush();
      h.deliverMuteEvents();
      assert.equal(h.player.muted, false, "explicit user unmute was lost");
      const call = await h.focus.acquire("call", async () => {});
      h.deliverMuteEvents();
      assert.equal(h.player.muted, true);
      call.release();
      h.player.play();
      await flush();
      h.deliverMuteEvents();
      assert.equal(
        h.player.muted,
        false,
        "temporary call muting became user preference",
      );
    } finally {
      h.cleanup();
    }
  });
test("an initially muted video stays muted on its first playback", async () => {
  const h = harness(undefined, { initialMuted: true });
  try {
    h.player.play();
    await flush();
    assert.equal(h.player.playing, true);
    assert.equal(h.player.muted, true);
  } finally {
    h.cleanup();
  }
});
test("a muted video preserves its preference across focus stolen by another player", async () => {
  const focus = new AudioFocusManager();
  const first = harness(focus),
    second = harness(focus);
  try {
    first.player.play();
    await flush();
    first.player.muted = true;
    second.player.play();
    await flush();
    first.player.play();
    await flush();
    assert.equal(first.player.playing, true);
    assert.equal(first.player.muted, true);
    assert.equal(second.player.playing, false);
  } finally {
    first.cleanup();
    second.cleanup();
  }
});
