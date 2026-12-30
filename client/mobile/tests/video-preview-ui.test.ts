import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import { createAttachmentScope } from "../src/features/conversation/attachments/attachment-scope.ts";
import { buildImagePreviewGallery } from "../src/features/image-preview/image-preview-gallery.ts";
import { formatFileSize } from "@/domain/messages/message-presenter";
import * as iconMetrics from "../src/components/icons/icon-metrics.ts";

function harness(
  file = "../src/features/video-preview/video-preview-view.tsx",
  saveSDKMedia: (
    resource: { uri: string },
    signal: AbortSignal,
  ) => Promise<void> = async () => {},
) {
  let cursor = 0;
  let pending: (() => void)[] = [];
  const slots: any[] = [];
  const requests: any[] = [];
  const diagnostics: unknown[][] = [];
  const environment = {
    focused: true,
    appState: "active",
    status: "readyToPlay",
    playing: false,
    plays: 0,
    pauses: 0,
    replays: 0,
    duration: 20,
  };
  const listeners: Record<string, Function> = {};
  const useXGUITheme = () => ({
    colors: { background4: "bg-4", background2: "bg-2", background5: "bg-5" },
  });
  const seeks: number[] = [];
  let appStateListener = (_value: string) => {};
  const player = {
    get status() {
      return environment.status;
    },
    get playing() {
      return environment.playing;
    },
    get duration() {
      return environment.duration;
    },
    set currentTime(seconds: number) {
      seeks.push(seconds);
      if (seconds < environment.duration) environment.status = "readyToPlay";
    },
    play() {
      environment.plays++;
      environment.playing = true;
    },
    pause() {
      environment.pauses++;
      environment.playing = false;
    },
    replay() {
      environment.replays++;
      environment.playing = true;
    },
  };
  const react = {
    useCallback: (fn: Function) => fn,
    useMemo: (fn: Function) => fn(),
    useRef(value: unknown) {
      const index = cursor++;
      slots[index] ??= { current: value };
      return slots[index];
    },
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in slots))
        slots[index] = typeof initial === "function" ? initial() : initial;
      return [
        slots[index],
        (value: any) => {
          slots[index] =
            typeof value === "function" ? value(slots[index]) : value;
        },
      ];
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const index = cursor++;
      const previous = slots[index];
      if (
        !previous ||
        deps.some((dep, position) => !Object.is(dep, previous.deps[position]))
      ) {
        pending.push(() => {
          previous?.cleanup?.();
          slots[index] = { deps, cleanup: effect() };
        });
      }
    },
  };
  const exports: Record<string, any> = {};
  function jsx(type: unknown, props: any) {
    if (typeof type === "function" && !file.endsWith("attachment-preview.tsx"))
      return type(props);
    if (type === "Pressable" && typeof props.children === "function") {
      return {
        type,
        props: {
          ...props,
          renderPress: props.children,
          children: props.children({ pressed: false }),
        },
      };
    }
    return { type, props };
  }
  const code = ts.transpileModule(
    readFileSync(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const context = {
    exports,
    AbortController,
    Error,
    console: {
      warn: (...args: unknown[]) => diagnostics.push(args),
      error: (...args: unknown[]) => diagnostics.push(args),
    },
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return { ...react, useLayoutEffect: react.useEffect };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "expo")
        return {
          useEvent: (_player: unknown, event: string) =>
            event === "playingChange"
              ? { isPlaying: environment.playing }
              : { status: environment.status },
          useEventListener: (
            _player: unknown,
            event: string,
            listener: Function,
          ) => {
            listeners[event] = listener;
          },
        };
      if (name === "expo-router")
        return { useIsFocused: () => environment.focused };
      if (name === "expo-navigation-bar")
        return { NavigationBar: "NavigationBar" };
      if (name === "expo-status-bar") return { StatusBar: "StatusBar" };
      if (name === "expo-video") {
        if (!file.endsWith("video-preview-view.tsx"))
          throw new Error("聊天卡片不能加载播放器");
        return {
          VideoView: "VideoView",
          useVideoPlayer: (_uri: string, setup: Function) => {
            setup(player);
            return player;
          },
        };
      }
      if (name === "@hugeicons/core-free-icons/dist/esm/PlayIcon")
        return { __esModule: true, default: "Play" };
      if (name === "@hugeicons/core-free-icons/dist/esm/PauseIcon")
        return { __esModule: true, default: "Pause" };
      if (name === "@hugeicons/core-free-icons/dist/esm/Download01Icon")
        return { __esModule: true, default: "Save" };
      if (name === "@hugeicons/core-free-icons/dist/esm/Cancel01Icon")
        return { __esModule: true, default: "Close" };
      if (name === "@/components/icons/app-icon") return { AppIcon: "AppIcon" };
      if (name === "@/components/icons/icon-metrics") return iconMetrics;
      if (name === "react-native")
        return {
          AppState: {
            get currentState() {
              return environment.appState;
            },
            addEventListener: (
              _name: string,
              listener: typeof appStateListener,
            ) => {
              appStateListener = listener;
              return { remove() {} };
            },
          },
          Pressable: "Pressable",
          View: "View",
          StyleSheet: {
            create: (styles: unknown) => styles,
            absoluteFill: { position: "absolute" },
          },
        };
      if (name === "react-native-safe-area-context")
        return {
          useSafeAreaInsets: () => ({ top: 0, bottom: 24, left: 0, right: 0 }),
        };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      if (name === "@/core/resource-models") return {};
      if (name === "@/data/resources/resource-media-library")
        return { MediaLibraryPermissionError: Error, saveSDKMedia };
      if (name === "@/features/image-preview/image-preview-gallery")
        return { buildImagePreviewGallery };
      if (name === "@/features/image-preview/image-preview-view")
        return { ImagePreviewView: "ImagePreview" };
      if (name === "@/features/video-preview/video-preview-view")
        return { VideoPreviewView: "VideoPreview" };
      if (name === "./attachment-scope") return { createAttachmentScope };
      if (name === "./use-attachments") return { prepare: undefined };
      if (name === "@/navigation/session-page") return { LivePage: "LivePage" };
      if (name === "@/domain/messages/message-presenter")
        return { formatFileSize };
      if (name === "@/xgui/components/xgui-loading-icon")
        return { XGUILoadingIcon: "XGUILoadingIcon" };
      if (name === "@/xgui/theme/use-xgui-theme") return { useXGUITheme };
      if (name === "@/xgui")
        return {
          XGUIPreviewBar: previewBar,
          useXGUIToast: () => ({ show() {} }),
          XGUIButton: "XGUIButton",
          XGUILoadingIcon: "XGUILoadingIcon",
          XGUIProgress: "XGUIProgress",
          useXGUITheme,
        };
      throw new Error(`unexpected import ${name}`);
    },
  };
  runInNewContext(code, context);
  return {
    api: exports,
    components: exports,
    requests,
    environment,
    diagnostics,
    seeks,
    time(currentTime: number) {
      listeners.timeUpdate({ currentTime });
    },
    end() {
      environment.playing = false;
      environment.status = "idle";
      listeners.playToEnd();
    },
    background(value: string) {
      environment.appState = value;
      appStateListener(value);
    },
    render(component: Function, props?: unknown) {
      cursor = 0;
      pending = [];
      return component(props);
    },
    commit() {
      pending.forEach((effect) => effect());
      pending = [];
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
    strictReplay() {
      slots.forEach((slot, index) => {
        if (slot?.deps) {
          slot.cleanup?.();
          slots[index] = undefined;
        }
      });
    },
  };
}

function nodes(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}
function text(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  return Array.isArray(node)
    ? node.map(text).join("")
    : text(node.props?.children);
}
const resource = {
  uri: "file:///cache/video.mp4",
  sizeBytes: 1024,
  identity: "video",
  source: "cache",
};
const previewBar = harness("../src/xgui/components/xgui-preview-bar.tsx").api
  .XGUIPreviewBar;
const buttons = (tree: unknown) =>
  nodes(tree)
    .filter((node) => node.type === "Pressable")
    .map((node) => node.props);
const playback = (tree: unknown) =>
  buttons(tree).find((button) =>
    ["播放视频", "暂停视频", "正在准备播放"].includes(
      button.accessibilityLabel,
    ),
  );

test("图片底栏悬浮不阻挡画布手势，保留安全区并允许保存期间关闭", () => {
  let closed = false;
  const bar = previewBar({
    saving: true,
    onSave() {},
    onClose: () => {
      closed = true;
    },
  });
  assert.equal(bar.props.pointerEvents, "box-none");
  assert.equal(bar.props.style.position, "absolute");
  const row = nodes(bar).find(
    (item) => item.props?.style?.[0]?.flexDirection === "row",
  );
  assert.equal(row.props.style.at(-1).paddingBottom, 24);
  assert.equal(row.props.pointerEvents, "box-none");
  const actions = buttons(bar);
  assert.deepEqual(
    actions.map((button) => button.accessibilityLabel),
    ["保存图片到相册", "关闭图片预览"],
  );
  assert.equal(actions[0].disabled, true);
  assert.equal(actions[1].disabled, false);
  const close = actions[1];
  const tile = nodes(close.children).find((item) => item.type === "View");
  assert.equal(tile.props.style.at(-1).backgroundColor, "bg-4");
  assert.equal(tile.props.style.at(-1).opacity, 0.2);
  assert.equal(
    nodes(close.children).find((item) => item.type === "AppIcon").props.color,
    "bg-2",
  );
  const pressed = nodes(close.renderPress({ pressed: true }));
  assert.equal(
    pressed.find((item) => item.type === "AppIcon").props.color,
    "bg-2",
  );
  assert.equal(
    pressed.find((item) => item.type === "View").props.style.at(-1).opacity,
    0.4,
  );
  actions[1].onPress();
  assert.equal(closed, true);
});

test("SDK 图库失焦和退后台释放预读，保存只保留当前原图，恢复时重新获取", async () => {
  const gate = Promise.withResolvers<void>();
  const h = harness(
    "../src/features/conversation/attachments/attachment-preview.tsx",
    () => gate.promise,
  );
  const held = new Set<string>();
  const ids = ["a", "b", "c"];
  const media = {
    client: {
      attachments: {
        async acquire(fileId: string) {
          assert.ok(!held.has(fileId));
          held.add(fileId);
          return {
            fileId,
            sizeBytes: 1,
            localUri: "file:///test/" + fileId,
            async release() {
              held.delete(fileId);
            },
          };
        },
      },
    },
    preview: { kind: "image", fileId: "b" },
    messageId: "b",
    messages: ids.map((id, seq) => ({
      id,
      seq,
      body: { type: "image", fileId: id },
    })),
    refs: new Map(
      ids.map((fileId) => [
        fileId,
        { fileId, kind: "image", type: "attachment" },
      ]),
    ),
    closePreview: () => assert.fail("失焦不能关闭路由"),
  };
  const page = h.api.AttachmentPreview({ media, routed: true }).props.children;
  async function draw() {
    const result = h.render(page.type, page.props);
    h.commit();
    await new Promise((resolve) => setImmediate(resolve));
    return result;
  }
  await draw();
  assert.deepEqual([...held].sort(), ids);
  h.environment.focused = false;
  assert.equal(await draw(), null);
  assert.equal(held.size, 0);
  h.environment.focused = true;
  await draw();
  const saving = (await draw()).props.onSave();
  h.background("background");
  assert.equal(await draw(), null);
  assert.deepEqual([...held], ["b"]);
  gate.resolve();
  await saving;
  await draw();
  assert.equal(held.size, 0);
  h.background("active");
  await draw();
  assert.deepEqual([...held].sort(), ids);
  h.unmount();
  assert.equal(held.size, 0);
});

test("只保存已下载的当前视频，连点不重复写相册，关闭时取消等待并归还附件", async () => {
  const gate = Promise.withResolvers<void>();
  const saved: string[] = [];
  let pending: AbortSignal | undefined;
  let releases = 0;
  const h = harness(
    "../src/features/conversation/attachments/attachment-preview.tsx",
    (file, signal) => {
      saved.push(file.uri);
      pending = signal;
      return gate.promise;
    },
  );
  const media = {
    client: {
      subscribe: () => () => {},
      attachments: {
        async acquire(fileId: string) {
          return {
            fileId,
            sizeBytes: 1024,
            localUri: resource.uri,
            async release() {
              releases++;
            },
          };
        },
      },
    },
    preview: { kind: "video", fileId: "video", mimeType: "video/mp4" },
    closePreview() {},
  };
  const page = h.api.AttachmentPreview({ media, routed: true }).props.children;
  function draw() {
    const view = h.render(page.type, page.props);
    h.commit();
    return view.props;
  }
  assert.equal(draw().onSave, undefined);
  await new Promise((resolve) => setImmediate(resolve));
  const video = draw();
  assert.equal(video.state.status, "ready");
  assert.deepEqual(saved, []);
  const saving = video.onSave();
  await video.onSave();
  assert.deepEqual(saved, [resource.uri]);
  assert.equal(draw().saving, true);
  h.background("background");
  assert.equal(draw().onSave, undefined);
  assert.equal(releases, 0);
  h.unmount();
  assert.equal(pending?.aborted, true);
  assert.equal(releases, 1);
  gate.resolve();
  await saving;
});

test("聊天视频卡片仅显示bg-4和bg-2播放按钮，长按不会误打开预览", () => {
  const h = harness("../src/features/conversation/messages/message-video.tsx");
  let presses = 0,
    longPresses = 0;
  const node = h.render(h.api.MessageVideo, {
    roundedBottom: true,
    onPress: () => presses++,
    onLongPress: () => longPresses++,
  });
  h.commit();
  assert.equal(h.requests.length, 0);
  assert.equal(node.props.style.at(-1).backgroundColor, "bg-4");
  const icon = nodes(node).find(
    (item) => item.type === "AppIcon" && item.props.icon === "Play",
  );
  assert.equal(icon.props.fill, "bg-2");
  assert.equal(icon.props.size, 28);
  node.props.onPressIn();
  node.props.onLongPress();
  node.props.onPress();
  assert.equal(longPresses, 1);
  assert.equal(presses, 0);
  node.props.onPressIn();
  node.props.onPress();
  assert.equal(presses, 1);
});

test("视频在播放与退出时固定使用textureView，避免切换原生渲染层", () => {
  const h = harness();
  for (const active of [true, false]) {
    const tree = h.render(h.components.DownloadedVideo, {
      active,
      resource,
      onRetry() {},
    });
    h.commit();
    const video = nodes(tree).find((node) => node.type === "VideoView");
    assert.equal(video.props.surfaceType, "textureView");
  }
  assert.equal(h.environment.plays, 1);
  assert.ok(h.environment.pauses > 0);
  assert.equal(h.requests.length, 0);
  h.unmount();
});

test("全屏视频中央播放或暂停，底部只留保存和关闭，进度随播放器更新", () => {
  const h = harness();
  let saves = 0,
    closes = 0;
  const draw = () => {
    const tree = h.render(h.components.DownloadedVideo, {
      active: true,
      resource,
      onRetry() {},
      onSave: () => saves++,
      close: () => closes++,
    });
    h.commit();
    return tree;
  };
  draw();
  h.time(5);
  const tree = draw();
  const video = nodes(tree).find((node) => node.type === "VideoView");
  assert.equal(video.props.fullscreenOptions.enable, false);
  assert.equal(video.props.nativeControls, false);
  assert.ok(video.props.player.timeUpdateEventInterval > 0);
  const progress = nodes(tree).find(
    (node) => node.props?.accessibilityLabel === "视频播放进度",
  );
  assert.equal(progress.props.accessibilityValue.now, 25);
  assert.equal(progress.props.accessibilityRole, "adjustable");
  const row = nodes(tree).find(
    (item) => item.props?.style?.[0]?.flexDirection === "row",
  );
  const actions = buttons(row);
  assert.deepEqual(
    actions.map((button) => button.accessibilityLabel),
    ["保存视频到相册", "关闭视频预览"],
  );
  const middle = nodes(tree).find(
    (item) =>
      item.props?.style?.justifyContent === "center" &&
      item.props.style.position === "absolute",
  );
  const pause = playback(middle);
  assert.equal(pause.accessibilityLabel, "暂停视频");
  assert.equal(
    nodes(pause.children)
      .find((item) => item.type === "View")
      .props.style.at(-1).opacity,
    0.2,
  );
  assert.equal(
    nodes(pause.children).find((item) => item.type === "AppIcon").props.fill,
    "bg-2",
  );
  const pressed = nodes(pause.renderPress({ pressed: true }));
  assert.equal(
    pressed.find((item) => item.type === "AppIcon").props.fill,
    "bg-2",
  );
  assert.equal(
    pressed.find((item) => item.type === "View").props.style.at(-1).opacity,
    0.4,
  );
  actions[0].onPress();
  pause.onPress();
  assert.equal(saves, 1);
  assert.equal(h.environment.pauses, 1);
  const resume = playback(draw());
  assert.equal(resume.accessibilityLabel, "播放视频");
  resume.onPress();
  assert.equal(h.environment.plays, 2);
  actions[1].onPress();
  assert.equal(closes, 1);
  h.unmount();
});

test("视频画布轻点独立于原生播放器，能隐藏再显示中央按钮且不切换播放状态", () => {
  const h = harness();
  function draw() {
    const tree = h.render(h.components.DownloadedVideo, {
      active: true,
      resource,
      onRetry() {},
      close() {},
      onSave() {},
    });
    h.commit();
    return tree;
  }
  function tapCanvas(tree: unknown) {
    // 原生视频会自行处理触摸，不能依赖点击从播放器向父按钮冒泡。
    const target = buttons(tree).find((button) =>
      button.accessibilityLabel?.endsWith("中央播放控件"),
    );
    assert.ok(target && !target.disabled);
    assert.equal(
      nodes(target.children).some((node) => node.type === "VideoView"),
      false,
    );
    target.onPress();
  }
  draw();
  for (const playing of [true, false]) {
    const visible = draw();
    assert.equal(
      playback(visible).accessibilityLabel,
      playing ? "暂停视频" : "播放视频",
    );
    tapCanvas(visible);
    const hidden = draw();
    assert.equal(playback(hidden), undefined);
    assert.ok(
      buttons(hidden).some(
        (button) =>
          button.accessibilityLabel === "保存视频到相册" && !button.disabled,
      ),
    );
    assert.ok(
      buttons(hidden).some(
        (button) =>
          button.accessibilityLabel === "关闭视频预览" && !button.disabled,
      ),
    );
    assert.ok(
      nodes(hidden).some(
        (node) => node.props?.accessibilityLabel === "视频播放进度",
      ),
    );
    tapCanvas(hidden);
    const restored = playback(draw());
    assert.equal(
      restored.accessibilityLabel,
      playing ? "暂停视频" : "播放视频",
    );
    assert.equal(h.environment.playing, playing);
    if (playing) restored.onPress();
  }
  assert.equal(h.environment.plays, 1);
  assert.equal(h.environment.pauses, 1);
  h.unmount();
});

function scrubbingVideo() {
  const h = harness();
  function draw(active = true) {
    const tree = h.render(h.components.DownloadedVideo, {
      active,
      resource,
      onRetry() {},
    });
    h.commit();
    return {
      bar: nodes(tree).find(
        (node) => node.props?.accessibilityLabel === "视频播放进度",
      ).props,
      toggle: playback(tree),
    };
  }
  draw().bar.onLayout({ nativeEvent: { layout: { width: 400 } } });
  const touch = (locationX: number) => ({
    nativeEvent: { identifier: "1", locationX, touches: [{}] },
  });
  return { h, draw, touch };
}

test("拖动时跟手预览，松手只定位一次，保留播放或暂停状态", () => {
  const { h, draw, touch } = scrubbingVideo();
  const { bar } = draw();
  assert.equal(bar.onStartShouldSetResponder(), true);
  bar.onResponderGrant(touch(40));
  bar.onResponderMove(touch(300));
  h.time(3);
  assert.equal(draw().bar.accessibilityValue.now, 75);
  assert.deepEqual(h.seeks, []);
  draw().bar.onResponderRelease(touch(300));
  assert.deepEqual(h.seeks, [15]);
  assert.equal(h.environment.playing, true);
  draw().toggle.onPress();
  draw().bar.onResponderGrant(touch(300));
  draw().bar.onResponderRelease(touch(80));
  assert.deepEqual(h.seeks, [15, 4]);
  assert.equal(h.environment.playing, false);
  h.unmount();
});

test("系统中断或退后台取消拖动；拖到末尾后仍能回拖并从新位置播放", () => {
  const { h, draw, touch } = scrubbingVideo();
  h.time(5);
  draw().bar.onResponderGrant(touch(200));
  draw().bar.onResponderTerminate();
  assert.equal(draw().bar.accessibilityValue.now, 25);
  draw().bar.onResponderGrant(touch(200));
  assert.equal(draw(false).bar.onStartShouldSetResponder(), false);
  draw().bar.onResponderRelease(touch(300));
  assert.deepEqual(h.seeks, []);
  draw().bar.onResponderGrant(touch(200));
  draw().bar.onResponderRelease(touch(500));
  assert.deepEqual(h.seeks, [20]);
  h.end();
  draw().bar.onResponderGrant(touch(390));
  draw().bar.onResponderRelease(touch(100));
  assert.deepEqual(h.seeks, [20, 5]);
  assert.equal(h.environment.playing, false);
  assert.equal(draw().bar.accessibilityValue.now, 25);
  draw().toggle.onPress();
  assert.equal(h.environment.playing, true);
  assert.equal(h.environment.replays, 0);
  h.unmount();
});

test("播放器只在就绪且前台时自动播放一次，缓冲变化不强制暂停，后台返回不自动出声", () => {
  const h = harness();
  const playingProps = { active: true, resource, onRetry() {} };
  h.render(h.components.DownloadedVideo, playingProps);
  h.commit();
  assert.equal(h.environment.plays, 1);
  h.environment.status = "loading";
  h.render(h.components.DownloadedVideo, playingProps);
  h.commit();
  assert.equal(h.environment.pauses, 0);
  h.environment.status = "readyToPlay";
  h.render(h.components.DownloadedVideo, { ...playingProps, active: false });
  h.commit();
  assert.ok(h.environment.pauses > 0);
  h.render(h.components.DownloadedVideo, playingProps);
  h.commit();
  assert.equal(h.environment.plays, 1);
  h.unmount();
  assert.equal(h.requests.length, 0);
});

test("播放结束时进度到头，仅点播放后重播", () => {
  const h = harness();
  const playingProps = { active: true, resource, onRetry() {} };
  h.render(h.components.DownloadedVideo, playingProps);
  h.commit();
  assert.equal(h.environment.plays, 1);

  h.time(19.9);
  h.end();
  const tree = h.render(h.components.DownloadedVideo, playingProps);
  h.commit();
  assert.equal(
    nodes(tree).some((node) => node.type === "XGUILoadingIcon"),
    false,
  );
  assert.equal(
    nodes(tree).find((node) => node.type === "XGUIProgress").props.value,
    100,
  );
  assert.equal(h.environment.plays, 1);
  assert.equal(h.environment.replays, 0);
  const play = playback(tree);
  assert.equal(play.accessibilityLabel, "播放视频");
  assert.equal(play.disabled, false);
  play.onPress();
  assert.equal(h.environment.replays, 1);
  h.unmount();
});

test("准备播放提示只在loading时出现，初始idle和暂停不误显示", () => {
  for (const status of ["idle", "loading", "readyToPlay"]) {
    const h = harness();
    h.environment.status = status;
    const tree = h.render(h.components.DownloadedVideo, {
      active: false,
      resource,
      onRetry() {},
    });
    h.commit();
    assert.equal(
      nodes(tree).some((node) => node.type === "XGUILoadingIcon"),
      status === "loading",
    );
    assert.equal(
      playback(tree)?.accessibilityLabel === "正在准备播放",
      status === "loading",
    );
    assert.equal(playback(tree)?.onPress, undefined);
    h.unmount();
  }
});

test("解码失败只提供重试播放，不重新下载文件", () => {
  const h = harness();
  h.environment.status = "error";
  let retries = 0;
  const tree = h.render(h.components.DownloadedVideo, {
    active: true,
    resource,
    onRetry: () => retries++,
  });
  h.commit();
  assert.match(text(tree), /视频已下载，但无法播放/);
  nodes(tree)
    .find((node) => node.type === "XGUIButton")
    .props.onPress();
  assert.equal(retries, 1);
  assert.equal(h.requests.length, 0);
  assert.equal(h.environment.plays, 0);
});
