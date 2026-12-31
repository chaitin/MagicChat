import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { rtcVideoStage } from "../src/domain/rtc/video-stage.ts";
import { rtcPresentationLayout } from "../src/domain/rtc/video-layout.ts";
import { applyRTCSubscriptions } from "../src/domain/rtc/rtc-subscriptions.ts";

const code = ts.transpileModule(
  readFileSync(
    new URL("../src/features/rtc/rtc-media-view.native.tsx", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function participant(identity: string, sharing = false) {
  const publication = (source: string, isMuted: boolean) => ({
    source,
    isMuted,
    isDesired: false,
    setSubscribed(subscribed: boolean) {
      this.isDesired = subscribed;
    },
    trackSid: `${identity}-${source}`,
    track: {},
  });
  return {
    identity,
    name: identity,
    audioTrackPublications: new Map(),
    videoTrackPublications: new Map([
      ["camera", publication("camera", false)],
      ["screen", publication("screen_share", !sharing)],
    ]),
  };
}
function harness(count = 15, os = "android") {
  const peers = Array.from({ length: count }, (_, i) =>
    participant(`p${i}`, i === 14),
  );
  const subscriptions: any[][] = [],
    sharing: boolean[] = [],
    state: any[] = [];
  const effects: { deps: any[]; cleanup?: () => void }[] = [];
  const pipObservations: { track: any; stopped: boolean }[] = [];
  const volumeTracks: unknown[] = [];
  let nativeVolume = 0;
  let stateIndex = 0,
    effectIndex = 0,
    dirty = false,
    width = 390;
  let pending: (() => void)[] = [];
  const jsx = (type: any, props: any) =>
    typeof type === "function" ? type(props) : { type, props };
  const exports: any = {};
  runInNewContext(code, {
    exports,
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return {
          useRef: (current: unknown) => ({ current }),
          useState(initial: any) {
            const index = stateIndex++;
            if (!(index in state))
              state[index] =
                typeof initial === "function" ? initial() : initial;
            return [
              state[index],
              (value: any) => {
                const next =
                  typeof value === "function" ? value(state[index]) : value;
                if (!Object.is(next, state[index])) {
                  state[index] = next;
                  dirty = true;
                }
              },
            ];
          },
          useEffect(effect: () => (() => void) | void, deps: any[]) {
            const index = effectIndex++,
              previous = effects[index];
            if (
              !previous ||
              deps.some((dep, i) => !Object.is(dep, previous.deps[i]))
            )
              pending.push(() => {
                previous?.cleanup?.();
                effects[index] = { deps, cleanup: effect() || undefined };
              });
          },
          useSyncExternalStore: () => 0,
        };
      if (name === "react/jsx-runtime")
        return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "react-native-safe-area-context")
        return { useSafeAreaInsets: () => ({ top: 50, left: 0, bottom: 20 }) };
      if (name === "react-native")
        return {
          View: "View",
          Image: "Image",
          Platform: { OS: os },
          Pressable: "Pressable",
          ScrollView: "ScrollView",
          useWindowDimensions: () => ({ width, height: 844 }),
        };
      if (name === "@livekit/react-native")
        return {
          VideoTrack: "VideoTrack",
          useTrackVolume: (track: unknown) => {
            volumeTracks.push(track);
            return nativeVolume;
          },
        };
      if (name === "@/infrastructure/rtc/picture-in-picture-video")
        return {
          observePictureInPictureVideo: (track: unknown) => {
            const observation = { track, stopped: false };
            pipObservations.push(observation);
            return () => {
              observation.stopped = true;
            };
          },
        };
      if (name === "@livekit/react-native-webrtc")
        return { RTCPIPView: "RTCPIPView", startIOSPIP() {} };
      if (name === "./speaking-indicator")
        return {
          SpeakingIndicator: "SpeakingIndicator",
          measuredAudioLevel: (p: any) => (p.isSpeaking ? p.audioLevel : 0),
        };
      if (name === "./system-picture-in-picture")
        return { registerIOSPictureInPicture: () => () => {} };
      if (name === "@/domain/rtc/video-stage") return { rtcVideoStage };
      if (name === "@/domain/rtc/video-layout")
        return { rtcPresentationLayout };
      if (name === "@/domain/rtc/participant")
        return { participantID: (p: any) => p.principal_id };
      if (name === "@/xgui") return { XGUIButton: "Button" };
      if (name === "@/components/icons/integration-icons")
        return { LayoutGrid: "LayoutGrid", PanelsTopLeft: "PanelsTopLeft" };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const media = {
    room: {
      localParticipant: peers[0],
      remoteParticipants: new Map(peers.slice(1).map((p) => [p.identity, p])),
      activeSpeakers: [],
    },
    subscribe: () => () => {},
    getSnapshot: () => 0,
    setVisibleVideos: (targets: any[]) => subscriptions.push(targets),
  };
  const props = {
    media,
    session: { id: "session", members: [], connections: [] },
    onSharingChange: (active: boolean) => sharing.push(active),
    visible: true,
    mini: false,
    fullScreen: false,
    systemPiP: false,
    controlsVisible: true,
    mediaControls: {
      type: "MeetingControls",
      props: { accessibilityLabel: "会议画面操作" },
    },
    pictureInPictureScope: "account",
  };
  let tree: any;
  let controlTaps = 0;
  Object.assign(props, { onToggleControls: () => controlTaps++ });
  function render() {
    for (let i = 0; i < 10; i++) {
      dirty = false;
      stateIndex = 0;
      effectIndex = 0;
      pending = [];
      tree = exports.RTCMediaView(props);
      for (const effect of pending) effect();
      if (!dirty) return;
    }
    throw new Error("Component did not settle");
  }
  function nodes(node: any): any[] {
    if (Array.isArray(node)) return node.flatMap((n) => nodes(n));
    if (!node || typeof node !== "object") return [];
    return [node, ...nodes(node.props?.children)];
  }
  function press(label: string) {
    const action = nodes(tree).find(
      (n) =>
        (n.props?.accessibilityLabel === label ||
          n.props?.children === label ||
          (Array.isArray(n.props?.children) &&
            n.props.children.join("") === label)) &&
        n.props.onPress,
    );
    assert.ok(action, `Missing action: ${label}`);
    action.props.onPress();
    render();
  }
  render();
  return {
    peers,
    speaker(index: number) {
      Object.assign(media.room, { activeSpeakers: [peers[index]] });
      render();
    },
    audio(mode = "audio") {
      Object.assign(props.session, {
        media_mode: mode,
        members: peers.map((peer) => ({
          principal_id: peer.identity,
          name: peer.identity,
          avatar: "https://example.com/" + peer.identity + ".png",
        })),
        connections: peers.map((peer) => ({
          identity: peer.identity,
          principal_id: peer.identity,
        })),
      });
      render();
    },
    visibility(visible: boolean) {
      props.visible = visible;
      render();
    },
    mini(value: boolean) {
      props.mini = value;
      render();
    },
    fullScreen(value: boolean) {
      props.fullScreen = value;
      render();
    },
    systemPiP(active: boolean) {
      props.systemPiP = active;
      render();
    },
    volume(value: number) {
      nativeVolume = value;
      render();
    },
    pipObservations,
    volumeTracks,
    subscriptions,
    sharing,
    nodes: () => nodes(tree),
    tree: () => tree,
    get controlTaps() {
      return controlTaps;
    },
    press,
    render,
    resize(value: number) {
      width = value;
      render();
    },
    controls(value: boolean) {
      props.controlsVisible = value;
      render();
    },
    unmount() {
      effects.forEach((e) => e.cleanup?.());
    },
  };
}

test("native UI renders both tracks, preserves the presenter across pages, and releases hidden video subscriptions", () => {
  const h = harness();
  assert.equal(h.sharing.at(-1), true);
  const sources = h
    .nodes()
    .filter((n) => n.type === "VideoTrack")
    .map((n) => [
      n.props.trackRef.participant.identity,
      n.props.trackRef.source,
    ]);
  assert.ok(
    sources.some(([id, source]) => id === "p14" && source === "camera"),
  );
  assert.ok(
    sources.some(([id, source]) => id === "p14" && source === "screen_share"),
  );
  h.press("下一页");
  assert.ok(
    h.subscriptions
      .at(-1)!
      .some((t: any) => t.identity === "p14" && t.source === "screen_share"),
  );
  assert.ok(
    h.subscriptions
      .at(-1)!
      .some(
        (t: any) =>
          t.identity === "p14" && t.source === "camera" && t.quality === 0,
      ),
  );
  h.press("放大p14");
  assert.equal(h.subscriptions.at(-1)![0].source, "camera");
  h.press("返回共享");
  h.press("隐藏人物栏");
  assert.equal(h.subscriptions.at(-1)!.length, 1);
  assert.equal(h.subscriptions.at(-1)![0].source, "screen_share");
  assert.equal(
    h.peers[14].videoTrackPublications.get("camera")!.isMuted,
    false,
  );
  h.press("显示人物栏");
  h.resize(1024);
  assert.equal(h.subscriptions.at(-1)!.length, 5);
  h.peers[14].videoTrackPublications.get("screen")!.isMuted = true;
  h.render();
  assert.equal(h.sharing.at(-1), false);
  assert.ok(h.subscriptions.at(-1)!.every((t: any) => t.source === "camera"));
  h.unmount();
  assert.equal(h.subscriptions.at(-1)!.length, 0);
});

for (const os of ["ios", "android"])
  test(
    os +
      " muted camera placeholders cover retained video with the same opaque background",
    () => {
      const h = harness(2, os);
      for (const peer of h.peers)
        peer.videoTrackPublications.get("camera")!.isMuted = true;
      h.render();
      const placeholders = h
        .nodes()
        .filter(
          (node) =>
            node.type === "View" &&
            node.props.style?.flex === 1 &&
            node.props.style?.alignItems === "center" &&
            node.props.style?.backgroundColor === "#2b2b2b",
        );
      assert.equal(placeholders.length, 2);
      assert.equal(
        h.nodes().filter((node) => node.type === "VideoTrack").length,
        os === "ios" ? 1 : 0,
      );
      h.unmount();
    },
  );

test("keeps the cameras visible while subscribing to an incoming screen share", () => {
  const h = harness();
  const screen = h.peers[14].videoTrackPublications.get("screen")!;
  screen.isMuted = true;
  const track = screen.track;
  h.render();
  const grid = h
    .nodes()
    .find((node) => node.type === "View" && node.props.onLayout);
  assert.ok(grid);
  assert.equal(h.sharing.at(-1), false);

  screen.isMuted = false;
  Object.assign(screen, { track: undefined });
  h.render();
  assert.equal(h.sharing.at(-1), false);
  assert.ok(
    h.nodes().some((node) => node.props.children === "正在加载共享画面…"),
  );
  assert.equal(h.subscriptions.at(-1)?.[0].source, "screen_share");
  assert.ok(
    h
      .nodes()
      .some(
        (node) =>
          node.type === "VideoTrack" && node.props.trackRef.source === "camera",
      ),
  );

  screen.track = track;
  h.render();
  assert.equal(h.sharing.at(-1), true);
  assert.ok(
    h
      .nodes()
      .some(
        (node) =>
          node.type === "VideoTrack" &&
          node.props.trackRef.source === "screen_share",
      ),
  );
});

test("keeps share selection available while the selected track is missing", () => {
  const h = harness();
  const unavailable = h.peers[14].videoTrackPublications.get("screen")!;
  unavailable.isMuted = true;
  h.render();
  unavailable.isMuted = false;
  Object.assign(unavailable, { track: undefined });
  h.render();
  assert.equal(h.sharing.at(-1), false);

  const ready = h.peers[0].videoTrackPublications.get("screen")!;
  ready.isMuted = false;
  h.render();
  assert.ok(h.nodes().some((n) => n.props?.accessibilityLabel === "共享内容"));
  assert.equal(h.subscriptions.at(-1)?.[0].identity, "p14");
  h.press("p0的屏幕");
  assert.equal(h.sharing.at(-1), true);
  assert.equal(h.subscriptions.at(-1)?.[0].identity, "p0");
  assert.ok(
    h
      .nodes()
      .some(
        (n) =>
          n.type === "VideoTrack" &&
          n.props.trackRef.source === "screen_share" &&
          n.props.trackRef.participant.identity === "p0",
      ),
  );
});

function assertVisibleCamerasSubscribed(h: ReturnType<typeof harness>) {
  applyRTCSubscriptions(h.peers.slice(1), h.subscriptions.at(-1)!, 9);
  const cameras = h
    .nodes()
    .filter(
      (n) => n.type === "VideoTrack" && n.props.trackRef.source === "camera",
    );
  for (const camera of cameras) {
    const { participant, publication } = camera.props.trackRef;
    if (participant !== h.peers[0])
      assert.equal(
        publication.isDesired,
        true,
        `visible camera ${participant.identity} must remain subscribed`,
      );
  }
  const active = h.peers
    .slice(1)
    .flatMap((p) => [...p.videoTrackPublications.values()])
    .filter((p) => p.isDesired);
  assert.ok(active.length <= 9);
  return cameras.map((n) => n.props.trackRef.participant.identity);
}

test("reserves a pending share slot on a full remote gallery page without changing page boundaries", () => {
  const h = harness(20);
  const screen = h.peers[14].videoTrackPublications.get("screen")!;
  const track = screen.track;
  screen.isMuted = true;
  h.render();
  h.press("下一页");
  assert.equal(assertVisibleCamerasSubscribed(h).length, 9);

  screen.isMuted = false;
  Object.assign(screen, { track: undefined });
  h.render();
  assert.deepEqual(
    assertVisibleCamerasSubscribed(h),
    Array.from({ length: 8 }, (_, i) => `p${i + 9}`),
  );
  assert.equal(screen.isDesired, true);
  assert.equal(h.sharing.at(-1), false);

  // The temporary reservation must not shift people onto another page.
  h.press("下一页");
  assert.deepEqual(assertVisibleCamerasSubscribed(h), ["p18", "p19"]);
  h.press("上一页");
  assertVisibleCamerasSubscribed(h);
  screen.track = track;
  h.render();
  assert.equal(h.sharing.at(-1), true);
  assertVisibleCamerasSubscribed(h);

  screen.isMuted = true;
  h.render();
  assert.deepEqual(
    assertVisibleCamerasSubscribed(h),
    Array.from({ length: 9 }, (_, i) => `p${i + 9}`),
  );
  h.unmount();
});

test("keeps all nine gallery tiles when a local preview or muted camera already leaves room for the pending share", () => {
  for (const includeLocal of [true, false]) {
    const h = harness(20);
    const screen = h.peers[14].videoTrackPublications.get("screen")!;
    screen.isMuted = true;
    h.render();
    if (!includeLocal) {
      h.press("下一页");
      h.peers[17].videoTrackPublications.get("camera")!.isMuted = true;
    }
    screen.isMuted = false;
    Object.assign(screen, { track: undefined });
    h.render();
    assertVisibleCamerasSubscribed(h);
    assert.equal(
      h.subscriptions.at(-1)!.filter((t) => t.source === "camera").length,
      9,
    );
    assert.equal(screen.isDesired, true);
    h.unmount();
  }
});

test("a pending local share does not consume a remote gallery subscription slot", () => {
  const h = harness(20);
  h.peers[14].videoTrackPublications.get("screen")!.isMuted = true;
  h.render();
  h.press("下一页");
  const screen = h.peers[0].videoTrackPublications.get("screen")!;
  screen.isMuted = false;
  Object.assign(screen, { track: undefined });
  h.render();
  assert.deepEqual(
    assertVisibleCamerasSubscribed(h),
    Array.from({ length: 9 }, (_, i) => `p${i + 9}`),
  );
  assert.equal(h.subscriptions.at(-1)!.length, 10);
  assert.equal(screen.isDesired, false);
  h.unmount();
});

test("hiding releases subscriptions without resetting the selected share or people page", () => {
  const h = harness();
  h.press("下一页");
  h.press("放大p14");
  const before = JSON.stringify(h.subscriptions.at(-1));
  h.visibility(false);
  assert.equal(h.subscriptions.at(-1)!.length, 0);
  h.visibility(true);
  assert.equal(JSON.stringify(h.subscriptions.at(-1)), before);
  h.unmount();
});

test("small video keeps only the main share subscribed and restores the chosen layout", () => {
  const h = harness();
  const before = h.subscriptions.at(-1)!;
  h.mini(true);
  const surface = h.nodes()[0];
  assert.equal(
    surface.props.style.flex,
    1,
    "the floating window owns its aspect ratio; the video surface must resize with its bounds",
  );
  assert.equal(surface.props.style.aspectRatio, undefined);
  assert.equal(h.subscriptions.at(-1)!.length, 1);
  assert.equal(h.subscriptions.at(-1)![0].source, "screen_share");
  assert.equal(h.nodes().filter((n) => n.type === "VideoTrack").length, 1);
  const stage = h
    .nodes()
    .find(
      (n) =>
        n.type === "Pressable" && n.props.accessibilityLabel === "p14的屏幕",
    );
  assert.equal(stage.props.style[1].position, "absolute");
  assert.equal(
    stage.props.style[1].inset,
    0,
    "small playback fills its measured stage without contributing intrinsic height",
  );
  h.mini(false);
  assert.deepEqual(h.subscriptions.at(-1), before);
  h.unmount();
});

test("small camera video keeps the same main remote participant and drops other video subscriptions", () => {
  const h = harness(3);
  const before = h.subscriptions.at(-1)!;
  const main = before.find((target) => target.quality === 2)!;
  h.mini(true);
  assert.equal(h.subscriptions.at(-1)!.length, 1);
  assert.deepEqual(h.subscriptions.at(-1)![0], main);
  assert.equal(h.nodes().filter((n) => n.type === "VideoTrack").length, 1);
  assert.equal(
    h.nodes().find((n) => n.type === "VideoTrack").props.objectFit,
    "cover",
  );
  h.mini(false);
  assert.deepEqual(h.subscriptions.at(-1), before);
  h.unmount();
});

test("view controls hide without consuming video space and the icon indicates the target layout", () => {
  const h = harness(4);
  h.controls(false);
  assert.equal(
    h.nodes().some((n) => n.type === "PanelsTopLeft"),
    false,
  );
  h.press("p0");
  assert.equal(
    h.controlTaps,
    1,
    "tapping the camera tile toggles controls across the whole video",
  );
  const trigger = h
    .nodes()
    .find((n) => n.props.accessibilityLabel === "显示会议控制");
  assert.equal(trigger.props.style.inset, 0);
  assert.equal(trigger.props.style.height, undefined);
  h.controls(true);
  assert.equal(h.nodes().filter((n) => n.type === "PanelsTopLeft").length, 1);
  h.press("发言人视图");
  assert.equal(h.nodes().filter((n) => n.type === "LayoutGrid").length, 1);
  h.press("宫格视图");
  h.controls(false);
  assert.equal(
    h
      .nodes()
      .some((n) => n.type === "LayoutGrid" || n.type === "PanelsTopLeft"),
    false,
  );
  h.unmount();
});

for (const os of ["android", "ios"])
  test(
    os +
      " full screen keeps gallery, avatars and speaker; only PiP selects one tile",
    () => {
      const h = harness(3, os);
      h.audio("video");
      h.peers[0].videoTrackPublications.get("camera")!.isMuted = true;
      h.fullScreen(true);
      assert.ok(
        h
          .nodes()
          .some(
            (n) =>
              n.type === "Image" && n.props.accessibilityLabel === "p0的头像",
          ),
      );
      const videos = () =>
        h.nodes().filter((n) => n.type === "VideoTrack" && n.props.trackRef);
      assert.equal(videos().length, 2);
      assert.ok(videos().every((n) => n.props.objectFit === "cover"));
      h.speaker(2);
      h.mini(true);
      assert.equal(videos()[0].props.trackRef.participant, h.peers[2]);
      assert.equal(h.subscriptions.at(-1)![0].identity, "p2");
      h.peers[2].videoTrackPublications.get("screen")!.isMuted = false;
      h.render();
      assert.equal(videos()[0].props.objectFit, "contain");
      for (const peer of h.peers)
        for (const pub of peer.videoTrackPublications.values())
          pub.isMuted = true;
      h.render();
      assert.ok(
        h
          .nodes()
          .some(
            (n) =>
              n.type === "Image" && n.props.accessibilityLabel === "p2的头像",
          ),
      );
      h.unmount();
    },
  );

test("full screen retains share and thumbnails; PiP fills its measured stage", () => {
  const h = harness();
  const count = h.nodes().filter((node) => node.type === "VideoTrack").length;
  h.fullScreen(true);
  for (const mini of [false, true]) {
    h.mini(mini);
    assert.equal(
      h.nodes().filter((node) => node.type === "VideoTrack").length,
      mini ? 1 : count,
    );
    const stage = h
      .nodes()
      .find((node) => node.props.accessibilityLabel === "发言人和参会成员");
    assert.ok(stage);
    const tile = h
      .nodes()
      .find(
        (node) =>
          node.type === "Pressable" &&
          Array.isArray(node.props.style) &&
          node.props.style[1]?.position === "absolute",
      );
    assert.equal(tile.props.style[1].position, "absolute");
    if (mini) assert.equal(tile.props.style[1].inset, 0);
    else assert.ok(tile.props.style[1].height > 0);
    assert.equal(tile.props.style[1].aspectRatio, undefined);
  }
  h.unmount();
});

for (const count of [2, 4, 9, 25]) {
  test(`${count} peers switch between a complete gallery and speaker with thumbnails`, () => {
    const h = harness(count);
    for (const p of h.peers)
      for (const track of p.videoTrackPublications.values())
        if (track.source === "screen_share") track.isMuted = true;
    h.render();
    assert.equal(
      h.nodes().filter((n) => n.type === "VideoTrack").length,
      Math.min(9, count),
    );
    h.press("发言人视图");
    assert.equal(
      h.nodes().filter((n) => n.type === "VideoTrack").length,
      Math.min(4, count),
    );
    h.press("宫格视图");
    assert.equal(
      h.nodes().filter((n) => n.type === "VideoTrack").length,
      Math.min(9, count),
    );
    for (const tile of h
      .nodes()
      .filter((n) => n.type === "Pressable" && Array.isArray(n.props.style))) {
      assert.ok(tile.props.style[1].height > 0);
      assert.ok(tile.props.style[1].width > 0);
    }
    h.unmount();
  });
}

test("audio meetings render every visible member's avatar, name and real level source without video capture", () => {
  const h = harness(4);
  h.audio();
  assert.equal(h.nodes().filter((n) => n.type === "VideoTrack").length, 0);
  assert.equal(h.nodes().filter((n) => n.type === "Image").length, 4);
  assert.equal(
    h.nodes().filter((n) => n.type === "SpeakingIndicator").length,
    4,
  );
  assert.equal(
    h.nodes().find((n) => n.type === "SpeakingIndicator").props.participant,
    h.peers[0],
  );
  for (const p of h.peers)
    assert.ok(
      h
        .nodes()
        .some((n) => n.type === "Text" && n.props.children === p.identity),
    );
  assert.equal(
    h.nodes().some((n) => n.props.accessibilityLabel === "发言人视图"),
    false,
  );
  h.unmount();
});

for (const os of ["ios", "android"])
  test(`${os} audio mini keeps names, avatars and measured volume; iOS owns one native PiP source`, () => {
    const h = harness(4, os);
    h.audio();
    h.mini(true);
    const nodes = h.nodes();
    assert.equal(nodes.filter((n) => n.type === "SpeakingIndicator").length, 1);
    assert.ok(nodes.some((n) => n.type === "Image" && n.props.source.uri));
    assert.ok(
      nodes.some(
        (n) =>
          n.type === "Text" &&
          typeof n.props.children === "string" &&
          /^p[0-3]$/.test(n.props.children),
      ),
    );
    const pip = nodes.filter((n) => n.type === "VideoTrack" && n.props.iosPIP);
    assert.equal(pip.length, os === "ios" ? 1 : 0);
    if (pip.length) {
      assert.equal(
        pip[0].props.trackRef,
        undefined,
        "audio PiP has no camera track",
      );
      assert.ok(pip[0].props.iosPIP.audioFallback.name);
      assert.equal(pip[0].props.iosPIP.stopAutomatically, false);
      assert.equal(
        pip[0].props.iosPIP.fallbackView,
        undefined,
        "AVKit must not reparent a Fabric child",
      );
    }
    h.unmount();
  });

test("iOS keeps the same PiP source position through camera mute, unsubscribe and recovery", () => {
  const h = harness(1, "ios");
  h.mini(true);
  const source = () =>
    h.nodes().find((n) => n.type === "VideoTrack" && n.props.iosPIP);
  assert.equal(
    source().props.iosPIP.stopAutomatically,
    false,
    "returning to chat must retain the system window for the next trip home",
  );
  assert.equal(
    source().props.iosPIP.fallbackView,
    undefined,
    "AVKit must not reparent a Fabric child",
  );
  function sourcePath(node: any, path = "root"): string | undefined {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const found = sourcePath(node[i], `${path}[${i}]`);
        if (found) return found;
      }
      return;
    }
    if (node.type === "VideoTrack" && node.props.iosPIP)
      return `${path}/VideoTrack`;
    return sourcePath(node.props?.children, `${path}/${node.type}`);
  }
  const path = sourcePath(h.tree());
  assert.ok(path);
  assert.equal(source().props.trackRef.participant, h.peers[0]);
  const camera = h.peers[0].videoTrackPublications.get("camera")!;
  const track = camera.track;
  for (const mode of ["muted", "restored", "unsubscribed", "restored"]) {
    camera.isMuted = mode === "muted";
    Object.assign(camera, {
      track: mode === "unsubscribed" ? undefined : track,
    });
    h.render();
    assert.equal(
      sourcePath(h.tree()),
      path,
      "camera changes must not replace AVKit's owning view tree",
    );
    assert.equal(
      h.nodes().filter((n) => n.type === "VideoTrack" && n.props.iosPIP).length,
      1,
    );
    assert.equal(!!source().props.trackRef, mode === "restored");
    assert.equal(source().props.iosPIP.audioFallback.name, "p0");
    assert.equal(source().props.iosPIP.startAutomatically, true);
    assert.ok(source().props.iosPIP.meetingScope);
  }
  h.unmount();
});

for (const os of ["android", "ios"])
  test(
    os +
      " keeps only the system PiP's primary video visible and releases it on exit, hiding or track changes",
    () => {
      const h = harness(3, os);
      const active = () =>
        h.pipObservations.filter((observation) => !observation.stopped);
      h.mini(true);
      assert.equal(
        active().length,
        0,
        "inline PiP follows normal viewport visibility",
      );
      h.systemPiP(true);
      assert.equal(active().length, 1);
      assert.equal(
        active()[0].track,
        h.nodes().find((n) => n.type === "VideoTrack").props.trackRef
          .publication.track,
      );
      const camera = active()[0];
      h.peers[2].videoTrackPublications.get("screen")!.isMuted = false;
      h.render();
      assert.equal(
        camera.stopped,
        true,
        "a new presenter releases the previous track",
      );
      assert.equal(active().length, 1);
      assert.equal(
        active()[0].track,
        h.peers[2].videoTrackPublications.get("screen")!.track,
      );
      h.visibility(false);
      assert.equal(active().length, 0);
      h.visibility(true);
      assert.equal(active().length, 1);
      h.systemPiP(false);
      assert.equal(
        active().length,
        0,
        "closing or expanding PiP restores viewport rules",
      );
      h.systemPiP(true);
      h.audio();
      assert.equal(
        active().length,
        0,
        "audio PiP does not keep a video subscription visible",
      );
      h.unmount();
      assert.ok(h.pipObservations.every((observation) => observation.stopped));
    },
  );

test("iOS video PiP without cameras distinguishes an open silent mic from a muted participant", () => {
  const h = harness(2, "ios");
  const local = { source: "microphone", isMuted: false, audioTrack: {} };
  Object.assign(h.peers[0], { isLocal: true, isMicrophoneEnabled: true });
  h.peers[0].audioTrackPublications.set("mic", local);
  h.peers[1].audioTrackPublications.set("mic", {
    source: "microphone",
    isMuted: true,
  });
  for (const peer of h.peers) peer.videoTrackPublications.clear();
  h.mini(true);
  const card = () =>
    h.nodes().find((n) => n.type === "VideoTrack" && n.props.iosPIP).props
      .iosPIP.audioFallback;
  assert.equal(card().name, "p0（我）");
  assert.equal(card().level, 0);
  assert.equal(card().muted, false);
  Object.assign(h.peers[0], { isSpeaking: true, audioLevel: 0.35 });
  h.render();
  assert.equal(card().level, 0.35);
  local.isMuted = true;
  h.render();
  assert.equal(card().name, "p1");
  assert.equal(card().muted, true);
  assert.equal(card().level, 0);
  h.unmount();
});

test("iOS video PiP without cameras clears retained audio samples when muted, unavailable or hidden", () => {
  const h = harness(1, "ios");
  const mic = { source: "microphone", isMuted: false, audioTrack: {} };
  h.peers[0].audioTrackPublications.set("mic", mic);
  h.peers[0].videoTrackPublications.clear();
  h.mini(true);
  const level = () =>
    h.nodes().find((n) => n.type === "VideoTrack" && n.props.iosPIP).props
      .iosPIP.audioFallback.level;
  h.volume(0.64);
  assert.equal(level(), 0.64);
  assert.equal(h.volumeTracks.at(-1), mic.audioTrack);
  mic.isMuted = true;
  h.render();
  assert.equal(
    level(),
    0,
    "the hook can retain 0.64 after its processor is removed",
  );
  assert.equal(h.volumeTracks.at(-1), undefined);
  mic.isMuted = false;
  h.render();
  assert.equal(level(), 0.64);
  const track = mic.audioTrack;
  Object.assign(mic, { audioTrack: undefined });
  h.render();
  assert.equal(level(), 0);
  mic.audioTrack = track;
  h.peers[0].audioTrackPublications.clear();
  h.render();
  assert.equal(level(), 0);
  h.peers[0].audioTrackPublications.set("mic", mic);
  h.render();
  assert.equal(level(), 0.64);
  h.visibility(false);
  assert.equal(level(), 0);
  h.visibility(true);
  assert.equal(level(), 0.64);
  h.volume(NaN);
  assert.equal(level(), 0, "invalid native samples must not reach AVKit");
  h.unmount();
});

for (const os of ["android", "ios"])
  test(`${os} audio cards and stage toggle the same controls as video without reserving space`, () => {
    const h = harness(4, os);
    h.audio();
    h.controls(false);
    const trigger = h
      .nodes()
      .find((n) => n.props?.accessibilityLabel === "显示会议控制");
    assert.ok(trigger);
    assert.equal(trigger.props.style.inset, 0);
    h.press("p0");
    assert.equal(h.controlTaps, 1);
    h.press("显示会议控制");
    assert.equal(h.controlTaps, 2);
    h.mini(true);
    assert.equal(
      h.nodes().some((n) => n.props?.accessibilityLabel === "显示会议控制"),
      false,
    );
    h.unmount();
  });

for (const os of ["android", "ios"])
  test(`${os} meeting buttons belong to the clipped media stage in audio, video and full screen`, () => {
    const h = harness(4, os);
    const assertInsideStage = () => {
      const stage = h
        .nodes()
        .find((n) => n.props?.accessibilityLabel === "参会成员宫格");
      assert.ok(stage);
      assert.equal(stage.props.style.position, "relative");
      assert.equal(stage.props.style.overflow, "hidden");
      assert.ok(
        stage.props.children
          .flat()
          .some((child: any) => child?.type === "MeetingControls"),
      );
    };
    assertInsideStage();
    h.audio();
    assertInsideStage();
    h.fullScreen(true);
    assertInsideStage();
    h.unmount();
  });
