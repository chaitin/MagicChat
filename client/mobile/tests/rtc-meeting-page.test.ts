import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(
  readFileSync(
    new URL("../src/features/rtc/meeting-page.tsx", import.meta.url),
    "utf8",
  ) + "\nexports.NativeMeetingPage = NativeMeetingPage;",
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

test("native meeting page denies WebView capture and owns its bridge only while mounted", () => {
  const effects: (() => void | (() => void))[] = [];
  const refs: { current: any }[] = [];
  const received: string[][] = [],
    scripts: string[] = [];
  let created = 0,
    closed = 0,
    published = 0,
    documents = 0,
    options: any;
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const exports: any = {};
  runInNewContext(code, {
    exports,
    URL,
    setTimeout: () => 1,
    clearTimeout() {},
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return {
          useCallback: (fn: unknown) => fn,
          useRef(current: unknown) {
            const ref = { current };
            refs.push(ref);
            return ref;
          },
          useState: (initial: unknown) => [
            typeof initial === "function" ? initial() : initial,
            () => {},
          ],
          useEffect: (fn: () => void) => effects.push(fn),
          useLayoutEffect: (fn: () => void) => effects.push(fn),
        };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-native")
        return { View: "View", ScrollView: "ScrollView" };
      if (name === "react-native-webview") return { WebView: "WebView" };
      if (name === "expo-crypto") return { randomUUID: () => "channel" };
      if (name === "expo-clipboard") return { setStringAsync: async () => {} };
      if (name === "@/infrastructure/rtc/page-bridge")
        return {
          createMeetingPageBridge(value: unknown) {
            created++;
            options = value;
            return {
              close: () => closed++,
              publish: () => published++,
              beginDocument: () => documents++,
              receive: (...value: string[]) => received.push(value),
            };
          },
        };
      if (name === "./rtc-media-view") return { RTCMediaView: "RTCMediaView" };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      if (name === "@/components/feedback/meeting-loading-state")
        return { MeetingLoadingState: "MeetingLoadingState" };
      if (name === "@/xgui")
        return {
          XGUIButton: "Button",
          useXGUITheme: () => ({ colors: { background0: "#fff" } }),
        };
      throw new Error("Unexpected import: " + name);
    },
  });
  const tree = exports.NativeMeetingPage({
    origin: "https://meet.test",
    settings: true,
    request: {},
    media: {},
    retry() {},
    controller: {
      getSnapshot: () => ({ mediaActive: false, recovering: false }),
    },
  });
  assert.equal(created, 0, "render must not subscribe to the controller");
  const frame = findType(tree, "WebView");
  assert.equal(frame.props.mediaCapturePermissionGrantType, "deny");
  assert.equal(frame.props.source.uri, "https://meet.test/embed/native");
  refs[0]!.current = {
    injectJavaScript: (value: string) => scripts.push(value),
  };
  const cleanups = effects.map((effect) => effect());
  assert.equal(created, 1);
  frame.props.onLoadStart();
  assert.equal(documents, 1);
  options.send({ kind: "snapshot" });
  assert.ok(scripts.length >= 1);
  frame.props.onMessage({
    nativeEvent: { data: "message", url: "https://meet.test/embed/native" },
  });
  frame.props.onLoadEnd();
  assert.deepEqual(received, [["message", "https://meet.test/embed/native"]]);
  assert.equal(published, 1);
  for (const cleanup of cleanups) cleanup?.();
  assert.equal(closed, 1);
  frame.props.onLoadEnd();
  assert.equal(published, 1, "unmounted pages must not use a closed bridge");
});

function failedPage(active = true) {
  const states: any[] = [],
    refs: any[] = [],
    effects: (() => unknown)[] = [];
  let stateIndex = 0,
    refIndex = 0,
    mounting = true,
    timeout = () => {};
  let notifyReady = () => {};
  let notifyMenu = (_open: boolean) => {};
  let notifyHeight = (_height: number) => {};
  let retries = 0,
    leaves = 0,
    stopCapture = false;
  const pending = Promise.withResolvers<void>();
  const snapshot = { mediaActive: active, recovering: false };
  const controller = {
    getSnapshot: () => snapshot,
    isJoining: () => false,
    leave: () => {
      leaves++;
      stopCapture = true;
      snapshot.mediaActive = false;
      return pending.promise;
    },
  };
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const exports: any = {};
  runInNewContext(code, {
    exports,
    URL,
    Error,
    setTimeout(fn: () => void) {
      timeout = fn;
      return 1;
    },
    clearTimeout() {},
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return {
          useCallback: (fn: unknown) => fn,
          useRef(initial: unknown) {
            return (refs[refIndex++] ??= { current: initial });
          },
          useState(initial: unknown) {
            const index = stateIndex++;
            if (!(index in states))
              states[index] =
                typeof initial === "function" ? initial() : initial;
            return [
              states[index],
              (value: unknown) => {
                states[index] = value;
              },
            ];
          },
          useEffect(fn: () => unknown) {
            if (mounting) effects.push(fn);
          },
          useLayoutEffect(fn: () => unknown) {
            if (mounting) effects.push(fn);
          },
        };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-native")
        return { View: "View", ScrollView: "ScrollView" };
      if (name === "react-native-webview") return { WebView: "WebView" };
      if (name === "expo-crypto") return { randomUUID: () => "channel" };
      if (name === "expo-clipboard") return { setStringAsync: async () => {} };
      if (name === "@/infrastructure/rtc/page-bridge")
        return {
          createMeetingPageBridge: (options: {
            onReady(): void;
            onMenuOpen(open: boolean): void;
            onControlsHeight(height: number): void;
          }) => {
            notifyReady = options.onReady;
            notifyMenu = options.onMenuOpen;
            notifyHeight = options.onControlsHeight;
            return {
              close() {},
              publish() {},
              receive() {},
              beginDocument() {},
            };
          },
        };
      if (name === "./rtc-media-view") return { RTCMediaView: "RTCMediaView" };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      if (name === "@/components/feedback/meeting-loading-state")
        return { MeetingLoadingState: "MeetingLoadingState" };
      if (name === "@/xgui")
        return {
          XGUIButton: "Button",
          useXGUITheme: () => ({ colors: { background0: "#fff" } }),
        };
      throw new Error("Unexpected import: " + name);
    },
  });
  function render(
    mini = false,
    audio = false,
    fullScreen = false,
    systemPiP = false,
  ) {
    stateIndex = refIndex = 0;
    return exports.NativeMeetingPage({
      origin: "https://meet.test",
      request: {},
      controller,
      media: {},
      session: { id: "meeting", media_mode: audio ? "audio" : "video" },
      mini,
      fullScreen,
      systemPiP,
      retry: () => retries++,
    });
  }
  const initial = render();
  const cleanups = effects.map((effect) => effect());
  mounting = false;
  return {
    render,
    pending,
    ready: () => notifyReady(),
    end: () => {
      snapshot.mediaActive = false;
    },
    menu: (open: boolean) => notifyMenu(open),
    controlsHeight: (height: number) => notifyHeight(height),
    frame: findType(initial, "WebView"),
    timeout: () => timeout(),
    cleanup: () =>
      cleanups.forEach((fn) => {
        if (typeof fn === "function") fn();
      }),
    get retries() {
      return retries;
    },
    get leaves() {
      return leaves;
    },
    get stopCapture() {
      return stopCapture;
    },
  };
}
function findType(node: any, type: string): any {
  if (!node || typeof node !== "object") return undefined;
  if (node.type === type) return node;
  const children = Array.isArray(node.props?.children)
    ? node.props.children
    : [node.props?.children];
  return children.map((child: any) => findType(child, type)).find(Boolean);
}

function findNode(node: any, label: string): any {
  if (!node || typeof node !== "object") return undefined;
  if (node.props?.children === label) return node;
  return [node.props?.children]
    .flat()
    .map((child) => findNode(child, label))
    .find(Boolean);
}
for (const failure of [
  "onError",
  "onHttpError",
  "onRenderProcessGone",
  "onContentProcessDidTerminate",
  "timeout",
]) {
  test(`native hangup remains available after ${failure}`, async () => {
    const h = failedPage();
    try {
      assert.equal(findNode(h.render(), "挂断通话"), undefined);
      if (failure === "timeout") h.timeout();
      else
        h.frame.props[failure]({
          nativeEvent: { description: "network unavailable", statusCode: 503 },
        });
      const tree = h.render();
      findNode(tree, "重试会议页面").props.onPress();
      assert.equal(h.retries, 1);
      findNode(tree, "挂断通话").props.onPress();
      assert.equal(
        h.leaves,
        1,
        "fallback must call the native controller directly",
      );
      assert.equal(h.stopCapture, true);
      assert.equal(
        findNode(h.render(), "挂断通话"),
        undefined,
        "capture is stopped while the server is pending",
      );
      h.pending.reject(new Error("meeting service offline"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(findNode(h.render(), "meeting service offline"));
    } finally {
      h.cleanup();
    }
  });
}
test("a failed settings page without a connection does not offer hangup", () => {
  const h = failedPage(false);
  try {
    h.frame.props.onRenderProcessGone();
    assert.equal(findNode(h.render(), "挂断通话"), undefined);
    assert.ok(findNode(h.render(), "重试会议页面"));
  } finally {
    h.cleanup();
  }
});
test("page failures do not consume the small video's playback area", () => {
  const h = failedPage();
  try {
    h.frame.props.onError({
      nativeEvent: { description: "network unavailable" },
    });
    const small = h.render(true);
    assert.equal(findNode(small, "重试会议页面"), undefined);
    assert.equal(findNode(small, "挂断通话"), undefined);
    const viewport = small.props.children.find(
      (node: any) => node?.props?.accessibilityLabel === "会议视频区域",
    );
    assert.equal(viewport.props.style.flex, 1);
    assert.equal(findType(viewport, "RTCMediaView").props.mini, true);
    assert.equal(findType(small, "WebView").props.style.height, 0);
    const frame = findType(small, "WebView");
    assert.equal(frame.props.containerStyle.flex, 0);
    assert.equal(frame.props.containerStyle.height, 0);
    assert.equal(frame.props.containerStyle.overflow, "hidden");
    assert.equal(frame.props.source.uri, h.frame.props.source.uri);
    assert.equal(
      findType(h.render(false), "WebView").props.containerStyle,
      undefined,
    );
    assert.ok(
      findNode(h.render(false), "重试会议页面"),
      "full view retains recovery actions",
    );
  } finally {
    h.cleanup();
  }
});

test("meeting page forwards system PiP visibility independently of inline minimization", () => {
  const h = failedPage();
  try {
    assert.equal(
      findType(h.render(true), "RTCMediaView").props.systemPiP,
      false,
    );
    assert.equal(
      findType(h.render(true, false, true, true), "RTCMediaView").props
        .systemPiP,
      true,
    );
    assert.equal(
      findType(h.render(false, false, true), "RTCMediaView").props.systemPiP,
      false,
    );
  } finally {
    h.cleanup();
  }
});

test("会议页面在桥接前显示居中占位，就绪后移除，切换小窗不重建网页", () => {
  const h = failedPage(false);
  try {
    assert.ok(findType(h.render(), "MeetingLoadingState"));
    h.ready();
    assert.equal(findType(h.render(), "MeetingLoadingState"), undefined);
    assert.equal(
      findType(h.render(true), "WebView").props.source.uri,
      h.frame.props.source.uri,
    );
  } finally {
    h.cleanup();
  }
});

test("menus reveal the existing full-height WebView without resizing the document or video", () => {
  const h = failedPage();
  try {
    const stage = (tree: any) =>
      tree.props.children.find(
        (n: any) => n?.props?.accessibilityLabel === "会议视频区域",
      );
    const container = (tree: any) =>
      tree.props.children.find(
        (n: any) => n?.props?.style?.position === "absolute",
      );
    h.controlsHeight(152);
    const closed = h.render();
    assert.equal(findType(closed, "ScrollView"), undefined);
    assert.equal(stage(closed).props.style.flex, 1);
    assert.equal(container(closed).props.style.inset, 0);
    assert.equal(container(closed).props.style.zIndex, 0);
    assert.equal(findType(closed, "WebView").props.containerStyle, undefined);
    assert.equal(
      findType(closed, "WebView").props.bounces,
      false,
      "dragging the meeting controls must not bounce the iOS document",
    );
    assert.equal(
      findType(closed, "WebView").props.overScrollMode,
      "never",
      "Android uses the same fixed control surface",
    );
    h.menu(true);
    const open = h.render();
    assert.equal(container(open).props.style.inset, 0);
    assert.equal(container(open).props.style.zIndex, 3);
    assert.equal(stage(open).props.style.flex, 1);
    assert.equal(
      findType(open, "WebView").props.containerStyle,
      undefined,
      "opening a sheet must not change the browser viewport",
    );
    const spacer = open.props.children.find(
      (n: any) => n?.props?.style?.height === 152,
    );
    assert.ok(
      spacer,
      "the control spacer preserves the native video size while the web menu is open",
    );
    h.menu(false);
    assert.equal(container(h.render()).props.style.zIndex, 0);
    assert.equal(container(h.render()).props.style.inset, 0);
  } finally {
    h.cleanup();
  }
});

test("joined audio meetings reserve the native member stage and keep web menus in the same layer", () => {
  const h = failedPage();
  try {
    const tree = h.render(false, true);
    const stage = tree.props.children.find(
      (n: any) => n?.props?.accessibilityLabel === "会议成员区域",
    );
    assert.ok(stage);
    assert.equal(
      findType(stage, "RTCMediaView").props.session.media_mode,
      "audio",
    );
    assert.equal(
      findType(tree, "WebView").props.style.backgroundColor,
      "transparent",
    );
  } finally {
    h.cleanup();
  }
});

test("a remote end restores the web page even before full-screen state is cleared", () => {
  const h = failedPage();
  try {
    h.ready();
    assert.equal(
      findType(h.render(false, false, true), "WebView").props.containerStyle
        .height,
      0,
    );
    h.end();
    const ended = h.render(false, false, true);
    assert.equal(findType(ended, "RTCMediaView"), undefined);
    assert.equal(findType(ended, "WebView").props.containerStyle, undefined);
    const web = ended.props.children.find((node: any) =>
      findType(node, "WebView"),
    );
    assert.equal(
      web.props.style.flex,
      1,
      "ended details keep a visible exit surface",
    );
  } finally {
    h.cleanup();
  }
});
