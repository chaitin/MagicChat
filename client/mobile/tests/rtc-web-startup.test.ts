import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { meetingOrigin } from "../src/infrastructure/rtc/meeting-origin.ts";

test("meeting origins accept HTTP domains and LAN addresses and normalize default ports", () => {
  for (const [input, expected] of [
    ["http://MEET.TEST:80/", "http://meet.test"],
    ["http://10.10.4.141:18084", "http://10.10.4.141:18084"],
    ["http://[2001:db8::1]:8080", "http://[2001:db8::1]:8080"],
    ["https://MEET.TEST:443", "https://meet.test"],
  ]) {
    assert.equal(meetingOrigin(input!), expected);
  }
  for (const input of [
    "ftp://meet.test",
    "http://user:pass@meet.test",
    "http://meet.test/path",
    "http://meet.test?token=secret",
    "http://meet.test#fragment",
  ]) {
    assert.throws(() => meetingOrigin(input));
  }
});

const code = ts.transpileModule(
  await readFile(
    new URL("../src/features/rtc/rtc-provider.web.tsx", import.meta.url),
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

test("native call shortcuts hide groups and expose only voice calls in direct chats", async () => {
  const source = ts.createSourceFile(
    "rtc-provider.tsx",
    await readFile(
      new URL("../src/features/rtc/rtc-provider.tsx", import.meta.url),
      "utf8",
    ),
    ts.ScriptTarget.Latest,
    true,
  );
  const hook = source.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "useRTCConversationActions",
  )!;
  const begin: unknown[][] = [],
    selected: unknown[] = [];
  const meeting = {
    id: "meeting",
    conversation_id: "direct",
    status: "active",
    kind: "meeting",
  };
  const state = {
    enabled: true,
    creationEnabled: true,
    sessions: [] as (typeof meeting)[],
  };
  const runtime = {
    moduleEnabled: true,
    controller: {
      subscribe() {},
      getSnapshot: () => state,
      begin: (...args: unknown[]) => {
        begin.push(args);
      },
      select: (value: unknown) => {
        selected.push(value);
      },
    },
  };
  const exports: any = {};
  runInNewContext(
    ts.transpileModule(hook.getText(source), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      Context: {},
      Phone: "Phone", PhoneData: "Phone", VideoData: "Video",
      emptySubscribe() {},
      emptySnapshot() {},
      useContext: () => runtime,
      useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) =>
        snapshot(),
      useMemo: (fn: () => unknown) => fn(),
    },
  );
  for (const type of ["group", "topic", "agent"])
    assert.equal(
      exports.useRTCConversationActions({ id: type, type }).length,
      0,
    );
  const actions = exports.useRTCConversationActions({
    id: "direct",
    type: "direct",
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].label, "语音通话");
  actions[0].onPress();
  assert.deepEqual(begin, [["direct", "audio"]]);
  state.sessions = [meeting];
  exports
    .useRTCConversationActions({ id: "direct", type: "direct" })[0]
    .onPress();
  assert.deepEqual(selected, [], "a direct voice call must not join an existing meeting");
  assert.deepEqual(begin, [["direct", "audio"], ["direct", "audio"]]);
  const call = { ...meeting, id: "call", kind: "call" };
  state.sessions = [call];
  exports.useRTCConversationActions({ id: "direct", type: "direct" })[0].onPress();
  assert.deepEqual(selected, [call]);
  state.creationEnabled = false;
  state.sessions = [];
  assert.equal(
    exports.useRTCConversationActions({ id: "direct", type: "direct" }).length,
    0,
  );
});

function browser(configured = true) {
  const states: any[] = [];
  const memos: { deps: unknown[]; value: unknown }[] = [];
  let memoCursor = 0;
  let providerDependencies: unknown[] | undefined;
  let pendingEffect: (() => () => void) | undefined;
  let providerCleanup: (() => void) | undefined;
  const requests: string[] = [];
  const listeners = new Map<string, () => Promise<void>>();
  const target = { id: "server", url: "https://chat.test", userId: "alice" };
  let cursor = 0,
    context: any = null;
  let frame: any;
  let presenceFrame: any;
  let renderingRoute = false,
    routeMounted = false;
  let routeEffect: (() => void) | undefined;
  let routeParams = { rtcSessionId: "" };
  const consumed = { current: null as string | null };
  const sequence = { current: 0 };
  let launch = {
    enabled: configured,
    url: configured ? "https://MEET.TEST:443" : "",
  };
  const exports: any = {};
  const jsx = (type: any, props: any, key: string) => ({ type, props, key });
  const api = {
    request: async (path: string) => {
      requests.push(path);
      return launch;
    },
  };
  const sdkListeners = new Set<(event: any) => void>();
  const sdk = Promise.resolve({
    subscribe: (fn: (event: any) => void) => {
      sdkListeners.add(fn);
      return () => sdkListeners.delete(fn);
    },
    modules: {
      get: async () => {
        requests.push("/api/client/rtc/launch");
        return {
          meetings: {
            ...launch,
            url: launch.enabled ? meetingOrigin(launch.url) : "",
          },
        };
      },
    },
    meetings: {
      open: async ({
        path = "/",
        params,
      }: {
        path?: string;
        params?: Record<string, string>;
      }) => {
        assert.ok(
          path === "/" ||
            (path.startsWith("/meetings/") && path !== "/meetings/new"),
          "the launcher must use an SDK-supported meeting path",
        );
        const url = new URL(path, launch.url);
        if (params) url.search = new URLSearchParams(params).toString();
        return { url: url.href };
      },
    },
  });
  listeners.set("focus", async () => {
    for (const fn of sdkListeners)
      fn({ name: "integrations.changed", data: { meetings: launch } });
  });
  runInNewContext(code, {
    exports,
    URL,
    URLSearchParams,
    window: {
      setInterval(_fn: () => void, delay: number) {
        assert.equal(delay, 30000);
        return 1;
      },
      clearInterval() {},
      addEventListener(name: string, fn: () => Promise<void>) {
        listeners.set(name, fn);
      },
      removeEventListener(name: string) {
        listeners.delete(name);
      },
    },
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "./meeting-presence-source.web")
        return { MeetingPresenceSource: "MeetingPresenceSource" };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      if (name === "@/providers/integration-provider")
        return { useIntegrations: () => sdk };
      if (name === "./meeting-web-frame")
        return { MeetingWebFrame: "MeetingWebFrame" };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react")
        return {
          createContext: () => ({ Provider: "Provider" }),
          useContext: () => context,
          useState(initial: any) {
            const index = cursor++;
            if (!(index in states)) states[index] = initial;
            return [
              states[index],
              (value: any) => {
                states[index] =
                  typeof value === "function" ? value(states[index]) : value;
              },
            ];
          },
          useMemo(fn: () => unknown, deps: unknown[]) {
            const index = memoCursor++;
            const previous = memos[index];
            if (
              !previous ||
              deps.some((value, i) => !Object.is(value, previous.deps[i]))
            )
              memos[index] = { deps, value: fn() };
            return memos[index].value;
          },
          useCallback: (fn: unknown) => fn,
          useRef: () => (renderingRoute ? consumed : sequence),
          useEffect(fn: () => () => void, dependencies: unknown[]) {
            if (renderingRoute) routeEffect = fn;
            else if (
              !providerDependencies ||
              dependencies.some(
                (value, index) => value !== providerDependencies![index],
              )
            ) {
              providerDependencies = dependencies;
              pendingEffect = fn;
            }
          },
        };
      if (name === "@/providers/integration-session")
        return {
          useIntegrationGeneration: () => 1,
          useIntegrationSession: () => target,
          useAuth: () => ({ generation: 1 }),
        };
      if (name === "@/data/protected-api-client")
        return {
          createProtectedApiClient: (value: unknown) => {
            assert.equal(value, target);
            return api;
          },
        };
      if (name === "@/infrastructure/rtc/meeting-origin")
        return { meetingOrigin };
      if (name === "react-native")
        return {
          View: "View",
          Alert: {
            alert() {
              throw new Error("unexpected alert");
            },
          },
        };
      if (name === "@/components/icons/integration-icons")
        return { Phone: "Phone", PhoneData: "Phone", VideoData: "Video", Video: "Video" };
      if (name === "@/components/buttons/compact-icon-button")
        return { CompactIconButton: "Button" };
      if (name === "@/xgui") return { XGUIButton: "Button" };
      if (name === "expo-router")
        return { useLocalSearchParams: () => routeParams };
      throw new Error(
        "Mobile Web must not import native transports or media: " + name,
      );
    },
  });
  const render = () => {
    cursor = 0;
    memoCursor = 0;
    const tree = exports.MobileRTCProvider({ children: "Chat" });
    assert.equal(tree.props.children[0], "Chat");
    context = tree.props.value;
    frame =
      tree.props.children.find(
        (node: any) => node?.type === "MeetingWebFrame",
      ) ?? false;
    presenceFrame =
      tree.props.children.find(
        (node: any) => node?.type === "MeetingPresenceSource",
      ) ?? null;
    if (pendingEffect) {
      providerCleanup?.();
      const effect = pendingEffect;
      pendingEffect = undefined;
      providerCleanup = effect();
    }
    if (routeMounted) {
      renderingRoute = true;
      exports.RTCNotificationRoute();
      renderingRoute = false;
      routeEffect?.();
    }
  };
  render();
  const cleanup = () => providerCleanup?.();
  return {
    exports,
    requests,
    states,
    target,
    render,
    cleanup,
    activity(active: boolean) {
      frame.props.onActivity(active);
      render();
    },
    async route(id: string) {
      routeMounted = true;
      routeParams = { rtcSessionId: id };
      render();
      await new Promise<void>((resolve) => setImmediate(resolve));
      render();
    },
    closing(value = true) {
      frame.props.onClosing(value);
      render();
    },
    close() {
      frame.props.onClose();
      render();
      render();
    },
    get frame() {
      return frame;
    },
    get presenceFrame() {
      return presenceFrame;
    },
    get ongoing() {
      return context.ongoing;
    },
    async settle() {
      await new Promise<void>((resolve) => setImmediate(resolve));
      render();
    },
    async configure(enabled: boolean, url = "https://meet.test") {
      launch = { enabled, url: enabled ? url : "" };
      await listeners.get("focus")!();
      await new Promise<void>((resolve) => setImmediate(resolve));
      render();
    },
  };
}

test("mobile Web drops cached presence on disable and waits for a fresh report after re-enable", async () => {
  const h = browser();
  try {
    await h.settle();
    await h.configure(true);
    const oldFrame = h.presenceFrame;
    const meeting = {
      id: "11111111-1111-4111-8111-111111111111",
      media_mode: "audio",
    };
    oldFrame.props.onChange(meeting);
    h.render();
    assert.equal(h.ongoing?.id, meeting.id);
    await h.configure(true);
    assert.equal(
      h.ongoing?.id,
      meeting.id,
      "unchanged configuration preserves confirmed presence",
    );
    await h.configure(false);
    assert.equal(h.presenceFrame, null);
    assert.equal(h.ongoing, null);
    await h.configure(true);
    assert.equal(h.ongoing, null);
    oldFrame.props.onChange(meeting);
    h.render();
    assert.equal(
      h.ongoing,
      null,
      "late reports from the removed source cannot repopulate the banner",
    );
    h.presenceFrame.props.onChange(meeting);
    h.render();
    assert.equal(h.ongoing?.id, meeting.id);
    h.presenceFrame.props.onChange(null);
    h.render();
    assert.equal(h.ongoing, null);
  } finally {
    h.cleanup();
  }
});

test("mobile Web scopes presence to the current service and authenticated account", async () => {
  const h = browser();
  try {
    await h.settle();
    await h.configure(true);
    const oldFrame = h.presenceFrame;
    const meeting = {
      id: "11111111-1111-4111-8111-111111111111",
      media_mode: "video",
    };
    oldFrame.props.onChange(meeting);
    h.render();
    assert.equal(h.ongoing?.id, meeting.id);
    await h.configure(true, "https://new-meet.test");
    assert.notEqual(
      h.presenceFrame.key,
      oldFrame.key,
      "service replacement remounts the presence frame",
    );
    assert.equal(h.ongoing, null);
    oldFrame.props.onChange(meeting);
    h.render();
    assert.equal(h.ongoing, null);
    const fresh = { ...meeting, id: "22222222-2222-4222-8222-222222222222" };
    h.presenceFrame.props.onChange(fresh);
    h.render();
    h.exports.useRTCRecordAction(h.ongoing.id)();
    await h.settle();
    assert.equal(
      h.frame.props.url,
      "https://new-meet.test/meetings/" + fresh.id,
    );
    h.close();
    await h.configure(true);
    assert.equal(h.ongoing, null, "switching back also needs a fresh report");
    h.presenceFrame.props.onChange(meeting);
    h.render();
    assert.equal(h.ongoing?.id, meeting.id);
    h.target.userId = "bob";
    h.render();
    assert.equal(h.ongoing, null);
  } finally {
    h.cleanup();
  }
});

test("mobile Web opens the configured meeting site and uses its browser login flow", async () => {
  const h = browser();
  try {
    await h.settle();
    const actions = h.exports.useRTCConversationActions({
      id: "direct",
      type: "direct",
    });
    assert.equal(actions.length, 1);
    assert.equal(actions[0].label, "语音通话");
    assert.equal(
      h.exports.useRTCConversationActions({ id: "group", type: "group" })
        .length,
      0,
    );
    actions[0].onPress();
    await h.settle();
    assert.equal(
      h.states[0].url,
      "https://meet.test/?conversation_id=direct&media_mode=audio",
    );
    h.activity(true);
    actions[0].onPress();
    await h.settle();
    assert.equal(
      h.states[0].url,
      "https://meet.test/?conversation_id=direct&media_mode=audio",
      "existing meeting stays loaded",
    );
    h.activity(false);
    h.exports.MobileRTCSettings().props.onPress();
    await h.settle();
    assert.equal(h.states[0].url, "https://meet.test/?settings=1");
    h.exports.RTCRecordButton({ sessionId: "ended" }).props.onPress();
    await h.settle();
    assert.equal(h.states[0].url, "https://meet.test/meetings/ended");
    h.exports
      .useRTCConversationActions({ id: "other", type: "direct" })[0]
      .onPress();
    await h.settle();
    assert.equal(
      h.states[0].url,
      "https://meet.test/?conversation_id=other&media_mode=audio",
    );
    assert.deepEqual(
      h.requests,
      ["/api/client/rtc/launch"],
      "no native-code or native session endpoints are called from a browser",
    );
  } finally {
    h.cleanup();
  }
});

test("mobile Web launches audio and video creation through the supported root entry", async () => {
  const h = browser();
  try {
    await h.settle();
    for (const mode of ["audio", "video"] as const) {
      h.exports.useRTCModuleActions().openMeetings(mode);
      await h.settle();
      assert.equal(h.frame.props.url, `https://meet.test/?media_mode=${mode}`);
      h.close();
    }
  } finally {
    h.cleanup();
  }
});

test("mobile Web hides unconfigured modules and updates entries on focus", async () => {
  const h = browser(false);
  const hidden = () => {
    assert.equal(
      h.exports.useRTCConversationActions({ id: "direct", type: "direct" })
        .length,
      0,
    );
    assert.equal(h.exports.RTCRecordButton({ sessionId: "meeting" }), null);
    assert.equal(h.exports.MobileRTCSettings(), null);
  };
  try {
    await h.settle();
    hidden();
    await h.configure(true);
    assert.ok(h.exports.RTCRecordButton({ sessionId: "meeting" }));
    await h.configure(false);
    hidden();
  } finally {
    h.cleanup();
  }
});

test("mobile Web never exposes the previous account's meeting launcher during a switch", async () => {
  const h = browser();
  try {
    await h.settle();
    h.target.userId = "bob";
    await h.settle();
    assert.equal(h.exports.RTCRecordButton({ sessionId: "meeting" }), null);
    assert.equal(
      h.exports.useRTCConversationActions({ id: "direct", type: "direct" })
        .length,
      0,
    );
  } finally {
    h.cleanup();
  }
});

test("notification navigation is consumed so normal and forced closure stay closed", async () => {
  const h = browser();
  const first = "11111111-1111-4111-8111-111111111111";
  const second = "22222222-2222-4222-8222-222222222222";
  try {
    await h.settle();
    await h.route(first);
    assert.equal(h.frame.props.url, `https://meet.test/meetings/${first}`);
    h.close(); // Normal and forced close use the same onClose callback.
    assert.equal(h.frame, false);
    await h.configure(true); // A launch refresh creates a new context value.
    await h.settle();
    assert.equal(h.frame, false);
    await h.route(second);
    assert.equal(h.frame.props.url, `https://meet.test/meetings/${second}`);
    h.close();
    assert.equal(h.frame, false);
    await h.route("");
    await h.route(second);
    assert.equal(
      h.frame.props.url,
      `https://meet.test/meetings/${second}`,
      "a fresh route can open the same meeting again",
    );
    h.close();
    h.target.userId = "bob";
    await h.settle();
    assert.equal(h.frame, false);
    await h.configure(true);
    await h.settle();
    assert.equal(
      h.frame.props.url,
      `https://meet.test/meetings/${second}`,
      "navigation consumption is scoped to the authenticated account",
    );
  } finally {
    h.cleanup();
  }
});

test("a notification waits for module configuration and ignores invalid meeting IDs", async () => {
  const h = browser(false);
  try {
    await h.settle();
    await h.route("invalid");
    await h.configure(true);
    assert.equal(h.frame, false);
    await h.configure(false);
    const id = "11111111-1111-4111-8111-111111111111";
    await h.route(id);
    assert.equal(h.frame, false);
    await h.configure(true);
    await h.settle();
    assert.equal(h.frame.props.url, `https://meet.test/meetings/${id}`);
    h.close();
    assert.equal(h.frame, false);
  } finally {
    h.cleanup();
  }
});

test("mobile Web queues launches until close acknowledgement, including after retry visibility", async () => {
  const h = browser();
  try {
    await h.settle();
    await h.route("11111111-1111-4111-8111-111111111111");
    const original = h.frame;
    h.activity(false);
    h.closing();
    const actions = h.exports.useRTCConversationActions({
      id: "direct",
      type: "direct",
    });
    actions[0].onPress();
    await h.settle();
    assert.equal(h.frame.props.url, original.props.url);
    assert.equal(h.states[0].closing, true);
    assert.ok(h.states[0].next.url.includes("conversation_id=direct"));
    h.close();
    assert.match(h.frame.props.url, /conversation_id=direct/);
    assert.notEqual(h.states[0].id, 1);
  } finally {
    h.cleanup();
  }
});
