import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { meetingTakenOver } from "../../shared/meeting-presence.ts";
import {
  incomingRTCInvitations,
  type RTCSession,
} from "@/adapters/sdk/meetings";

const source = ts.transpileModule(
  (await readFile(
    new URL("../src/features/rtc/rtc-provider.tsx", import.meta.url),
    "utf8",
  )) + "\nexport { CallHost, CallBackground }\n",
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const snapshot = (patch: Partial<RTCSession>): RTCSession => ({
  id: "old",
  conversation_id: "conversation",
  kind: "call",
  media_mode: "audio",
  status: "ended",
  version: 1,
  created_by: "caller",
  locked: false,
  end_reason: "completed",
  created_at: new Date().toISOString(),
  started_at: null,
  ended_at: null,
  deadline: null,
  members: [],
  participants: [],
  connections: [],
  connection: null,
  invitations: [],
  allowed_actions: [],
  room_id: "room",
  server_time: new Date().toISOString(),
  lease: null,
  ...patch,
});
const presentationScenarios = [
  { kind: "meeting", scenario: "ended" },
  { kind: "meeting", scenario: "minimized-ended" },
  { kind: "meeting", scenario: "unconnected-meeting" },
  { kind: "meeting", scenario: "active" },
  { kind: "meeting", scenario: "joining" },
  { kind: "meeting", scenario: "recovering" },
  { kind: "meeting", scenario: "blocked" },
  { kind: "meeting", scenario: "minimized-blocked" },
  { kind: "meeting", scenario: "retry-blocked" },
  { kind: "meeting", scenario: "viewing-meeting" },
  { kind: "meeting", scenario: "departed-meeting" },
  { kind: "meeting", scenario: "joining-meeting" },
  { kind: "meeting", scenario: "recovering-meeting" },
  { kind: "meeting", scenario: "clock-ahead" },
  { kind: "meeting", scenario: "clock-behind" },
  { kind: "meeting", scenario: "disabled-incoming" },
  { kind: "meeting", scenario: "disabled-active" },
  { kind: "call", scenario: "ended" },
  { kind: "call", scenario: "active" },
  { kind: "call", scenario: "minimized-blocked" },
];
for (const { kind, scenario } of presentationScenarios)
  test(`mobile ${kind} incoming controls with ${scenario} selection`, async (t) => {
    const skew =
      scenario === "clock-ahead"
        ? 60000
        : scenario === "clock-behind"
          ? -60000
          : 0;
    const passive = ["viewing-meeting", "departed-meeting"].includes(scenario);
    const ongoing = ["joining-meeting", "recovering-meeting"].includes(
      scenario,
    );
    const incoming = snapshot({
      id: "incoming",
      kind,
      status: "ringing",
      allowed_actions: ["accept", "reject"],
      invitations: [
        {
          id: "invite",
          user_id: "me",
          status: "pending",
          expires_at: new Date(Date.now() - skew + 30000).toISOString(),
        },
      ],
    });
    const selected = snapshot({
      kind,
      status: scenario.endsWith("meeting") ? "active" : "ended",
    });
    if (
      [
        "active",
        "disabled-active",
        "joining",
        "recovering",
        "blocked",
        "minimized-blocked",
        "retry-blocked",
        "joining-meeting",
        "recovering-meeting",
      ].includes(scenario)
    ) {
      selected.status = "active";
      selected.connection = {
        id: "connection",
        user_id: "me",
        identity: "me",
        generation: 1,
        status: "connected",
        connection_phase:
          scenario.endsWith("active") || scenario.includes("blocked")
            ? "connected"
            : scenario.includes("joining")
              ? "joining"
              : "recovering",
        phase_deadline: null,
        recovery_deadline: null,
      };
    }
    if (scenario === "departed-meeting")
      selected.connection = {
        id: "left",
        user_id: "me",
        identity: "me",
        generation: 1,
        status: "left",
        connection_phase: "left",
        left_reason: "left",
        phase_deadline: null,
        recovery_deadline: null,
      };
    if (scenario === "disabled-active") selected.allowed_actions = ["leave"];
    let closes = 0,
      leaves = 0;
    const state = {
      enabled: true,
      selected: selected as RTCSession | null,
      sessions: passive || ongoing ? [] : [incoming],
      minimized:
        scenario === "minimized-ended" || scenario === "minimized-blocked",
      error: "",
      syncError: "",
      busy: false,
      camera: false,
      recovering: scenario.includes("recovering"),
      mediaActive: scenario.endsWith("active"),
    };
    const accepted: RTCSession[] = [],
      rejected: RTCSession[] = [];
    const foregroundChanges: [boolean, boolean | undefined][] = [];
    const controller = {
      setForeground: (foreground: boolean, stopCamera?: boolean) => {
        foregroundChanges.push([foreground, stopCamera]);
      },
      userId: "me",
      serverNow: () => Date.now() - skew,
      close: () => {
        closes++;
        state.selected = null;
      },
      restore: () => {
        state.minimized = false;
      },
      minimize: () => {
        state.minimized = true;
      },
      leave: async () => {
        leaves++;
      },
      subscribe: () => () => {},
      getSnapshot: () => state,
      isJoining: () => scenario.includes("joining"),
      microphoneRequest: () => null,
      accept: async (s: RTCSession) => {
        accepted.push(s);
      },
      reject: async (s: RTCSession) => {
        rejected.push(s);
      },
    };
    let audioBlocked = scenario.includes("blocked"),
      audioStarts = 0;
    const alerts: unknown[][] = [];
    let keyboardDismissals = 0;
    let inputFocused = true;
    let keyboardVisible = true;
    let layoutEffectIndex = 0;
    const layoutEffects: {
      dependencies: unknown[];
      cleanup?: (() => void) | void;
    }[] = [];
    const visibility: boolean[] = [];
    let flips = 0;
    const media = {
      switchCamera: async () => {
        flips++;
      },
      subscribe: () => () => {},
      getSnapshot: () => ({}),
      needsAudioGesture: () => audioBlocked,
      resumeAudio: async () => {
        audioStarts++;
        if (scenario === "retry-blocked" && audioStarts === 1)
          throw new Error("blocked");
        audioBlocked = false;
      },
    };
    const exports: any = {};
    const refs: { current: unknown }[] = [];
    let refIndex = 0;
    let dismissedInvitation: unknown = null;
    const presentationStates: unknown[] = [];
    let pipListener = (
      _active: boolean,
      _restore?: boolean,
      _presentation?: "compact" | "fullScreen",
      _starting?: boolean,
    ) => {};
    let appState = "active";
    let systemStarts = 0;
    let systemStartResult = false;
    let systemStartGate: Promise<boolean> | undefined;
    let platform = "ios";
    let effectIndex = 0;
    const effects: { deps: unknown[]; cleanup?: () => void }[] = [];
    runInNewContext(source, {
      exports,
      setTimeout: () => 1,
      clearTimeout() {},
      require: (name: string) => {
        if (name === "expo-clipboard")
          return { setStringAsync: async () => {} };
        if (name === "@/domain/rtc/participant")
          return {
            participantID: (v: any) => v.principal_id ?? v.user_id,
            participantMatches: (v: any, id: string) =>
              v.principal_id === id || v.user_id === id,
          };

        if (name === "./floating-meeting-surface")
          return { FloatingMeetingSurface: "FloatingMeetingSurface" };
        if (name === "./meeting-page") return { MeetingPage: "MeetingPage" };
        if (name === "./private-call-page")
          return { PrivateCallPage: "PrivateCallPage" };
        if (name === "@/components/navigation/app-header")
          return { AppHeader: "AppHeader" };
        if (name === "@/components/buttons/compact-icon-button")
          return { CompactIconButton: "CompactIconButton" };
        if (name === "@/xgui/components/xgui-overlay-host")
          return { XGUIOverlay: "XGUIOverlay" };
        if (name === "react/jsx-runtime")
          return {
            jsx: (type: unknown, props: unknown) => ({ type, props }),
            jsxs: (type: unknown, props: unknown) => ({ type, props }),
          };
        if (name === "./system-picture-in-picture")
          return {
            configureSystemPictureInPicture: async () => false,
            enterSystemPictureInPicture: async () => {
              systemStarts++;
              return systemStartGate ?? systemStartResult;
            },
            subscribeSystemPictureInPicture: (
              _scope: string,
              listener: typeof pipListener,
            ) => {
              pipListener = listener;
              return () => {};
            },
          };
        if (name.endsWith("/meeting-presence")) return { meetingTakenOver };
        if (name === "react-native-safe-area-context")
          return { useSafeAreaInsets: () => ({ top: 50, right: 12 }) };
        if (name === "react")
          return {
            useRef: (initial: unknown) =>
              (refs[refIndex++] ??= { current: initial }),
            createContext: () => ({}),
            useContext: () => ({
              origin: "https://meet.test",
              request: async () => ({}),
              settings: false,
              setSettings() {},
              controller,
              media,
              moduleEnabled: !scenario.startsWith("disabled-"),
              scope: "account-a",
            }),
            useSyncExternalStore: (_subscribe: unknown, get: () => unknown) =>
              get(),
            useState: (initial: unknown) => {
              const index = stateIndex++;
              if (!(index in presentationStates))
                presentationStates[index] = initial;
              return index === 0
                ? [
                    dismissedInvitation,
                    (value: unknown) => {
                      dismissedInvitation = value;
                    },
                  ]
                : [
                    presentationStates[index],
                    (value: unknown) => {
                      presentationStates[index] = value;
                    },
                  ];
            },
            useCallback: (fn: unknown) => fn,
            useEffect(fn: () => void | (() => void), deps: unknown[]) {
              const index = effectIndex++;
              const previous = effects[index];
              if (
                previous &&
                deps.every((value, i) => Object.is(value, previous.deps[i]))
              )
                return;
              previous?.cleanup?.();
              effects[index] = { deps, cleanup: fn() || undefined };
            },
            useLayoutEffect(
              fn: () => (() => void) | void,
              dependencies: unknown[],
            ) {
              const index = layoutEffectIndex++;
              const previous = layoutEffects[index];
              if (
                previous &&
                dependencies.length === previous.dependencies.length &&
                dependencies.every((value, i) =>
                  Object.is(value, previous.dependencies[i]),
                )
              )
                return;
              previous?.cleanup?.();
              layoutEffects[index] = { dependencies, cleanup: fn() };
            },
          };
        if (name.endsWith("/rtc") || name.endsWith("/sdk/meetings"))
          return { incomingRTCInvitations };
        if (name === "react-native")
          return {
            Modal: "Modal",
            Platform: {
              get OS() {
                return platform;
              },
            },
            AppState: {
              get currentState() {
                return appState;
              },
            },
            Keyboard: {
              dismiss() {
                // React Native's Keyboard.dismiss also blurs the focused input.
                keyboardDismissals++;
                inputFocused = false;
                keyboardVisible = false;
              },
            },
            View: "View",
            Pressable: "Pressable",
            ScrollView: "ScrollView",
            Alert: { alert: (...args: unknown[]) => alerts.push(args) },
          };
        if (name === "@/xgui")
          return {
            XGUIButton: "Button",
            useXGUITheme: () => ({ colors: {} }),
          };
        if (name === "@/components/mi-sans-text") return { Text: "Text" };
        return {};
      },
    });
    for (const hidden of [true, false]) {
      const background = exports.CallBackground({
        hidden,
        children: "ChatNavigator",
      });
      assert.equal(background.props.accessibilityElementsHidden, hidden);
      assert.equal(
        background.props.importantForAccessibility,
        hidden ? "no-hide-descendants" : "auto",
      );
      assert.equal(background.props.children, "ChatNavigator");
    }
    let stateIndex = 0;
    const onVisibilityChange = (value: boolean) => visibility.push(value);
    const render = () => {
      layoutEffectIndex = 0;
      effectIndex = 0;
      stateIndex = 0;
      refIndex = 0;
      return exports.CallHost({ onVisibilityChange });
    };
    const tree = render();
    if (scenario === "disabled-incoming") {
      assert.equal(tree, null);
      assert.equal(visibility.at(-1), false);
      assert.equal(keyboardDismissals, 0);
      assert.equal(inputFocused, true);
      return;
    }
    assert.equal(visibility.at(-1), scenario !== "minimized-blocked");
    assert.equal(
      typeof tree.props.onRequestClose,
      scenario === "minimized-blocked" ? "undefined" : "function",
    );
    const initiallyVisible = scenario !== "minimized-blocked";
    assert.equal(keyboardDismissals, initiallyVisible ? 1 : 0);
    assert.equal(inputFocused, !initiallyVisible);
    assert.equal(keyboardVisible, !initiallyVisible);
    render();
    assert.equal(
      keyboardDismissals,
      initiallyVisible ? 1 : 0,
      "call updates must not dismiss input within the visible meeting",
    );
    assert.equal(tree.type, "XGUIOverlay");
    assert.equal(tree.props.priority, 1_000_000);
    assert.equal(tree.props.modal, scenario !== "minimized-blocked");
    assert.equal(
      tree.props.children.props.accessibilityViewIsModal,
      scenario !== "minimized-blocked",
    );
    const nodes: any[] = [];
    function visit(node: any) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(visit);
        return;
      }
      nodes.push(node);
      visit(node.props?.children);
      visit(node.props?.mediaControls);
    }
    visit(tree);
    if (kind === "call") {
      const page = nodes.find((node) => node.type === "PrivateCallPage");
      assert.ok(page, "private calls use the native call page");
      assert.equal(
        nodes.some((node) => node.type === "MeetingPage"),
        false,
      );
      assert.equal(page.props.controller, controller);
      assert.equal(page.props.media, media);
      assert.equal(page.props.incoming, scenario === "ended");
      assert.equal(
        page.props.session,
        scenario === "ended" ? incoming : selected,
      );
      assert.equal(page.props.mini, scenario === "minimized-blocked");
      const surface = nodes.find(
        (node) => node.type === "FloatingMeetingSurface",
      );
      assert.equal(surface.props.mini, scenario === "minimized-blocked");
      if (scenario === "minimized-blocked") surface.props.onRestore();
      else tree.props.onRequestClose();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(
        systemStarts,
        0,
        "audio call minimization needs no video PiP",
      );
      assert.equal(leaves, 0, "minimizing retains the call");
      assert.equal(alerts.length, 0);
      return;
    }
    const page = nodes.find((node) => node.type === "MeetingPage");
    if (scenario === "minimized-blocked") {
      assert.equal(
        page.props.visible,
        true,
        "ongoing audio stays measured for system PiP while its dock allows navigation",
      );
      assert.equal(
        nodes.find((node) => node.type === "FloatingMeetingSurface").props.dock,
        false,
        "iOS has no application call bar",
      );
      state.minimized = false;
      render();
      assert.equal(keyboardDismissals, 1);
      assert.equal(inputFocused, false);
      assert.equal(keyboardVisible, false);
      state.minimized = true;
      inputFocused = keyboardVisible = true;
      render();
      assert.equal(keyboardDismissals, 1);
      assert.equal(inputFocused, true, "minimized calls allow chat input");
      return;
    }
    assert.ok(page, "the meeting service supplies every meeting control");
    assert.equal(page.props.controller, controller);
    assert.equal(page.props.media, media);
    assert.equal(page.props.origin, "https://meet.test");
    const owns =
      ongoing ||
      [
        "active",
        "joining",
        "recovering",
        "blocked",
        "retry-blocked",
        "disabled-active",
      ].includes(scenario);
    assert.equal(page.props.session, owns || passive ? selected : incoming);
    if (scenario === "departed-meeting") {
      selected.status = "ended";
      const endedNodes: any[] = [];
      const collect = (node: any) => {
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        if (!node || typeof node !== "object") return;
        endedNodes.push(node);
        collect(node.props?.children);
      };
      collect(render());
      assert.equal(
        endedNodes.find((node) => node.type === "AppHeader").props.title,
        "会议详情",
      );
      assert.equal(
        endedNodes.some((node) => node.props?.children === "关闭"),
        false,
      );
    }
    assert.equal(
      nodes.some((node) =>
        ["接听", "拒绝", "开启麦克风"].includes(node.props?.children),
      ),
      false,
      "host must not duplicate service controls",
    );
    assert.equal(accepted.length, 0);
    assert.equal(rejected.length, 0);
    tree.props.onRequestClose();
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (owns) {
      assert.equal(
        render().props.modal,
        true,
        "failed system PiP keeps the meeting accessible",
      );
      assert.equal(alerts.at(-1)?.[0], "无法开启画中画");
    } else if (!passive) assert.equal(state.minimized, true);
    else assert.equal(closes, 1);
    assert.equal(leaves, 0, "hiding a page never disconnects native media");
    if (scenario === "active") {
      selected.media_mode = "video";
      controller.minimize();
      const small = render();
      const nodes: any[] = [];
      const visit = (node: any) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        nodes.push(node);
        visit(node.props?.children);
        visit(node.props?.mediaControls);
      };
      visit(small);
      assert.equal(
        small.props.modal,
        false,
        "chat remains interactive during small video playback",
      );
      const surface = nodes.find((n) => n.type === "FloatingMeetingSurface");
      assert.equal(
        surface.props.onSystemPiP,
        undefined,
        "inline controls never background the conversation",
      );
      const smallPage = nodes.find((n) => n.type === "MeetingPage");
      assert.equal(surface.props.mini, false);
      assert.equal(
        surface.props.dock,
        false,
        "iOS reserves miniature video for AVKit without an application call bar",
      );
      assert.equal(surface.props.hidden, true);
      assert.equal(smallPage.props.visible, false);
      assert.equal(smallPage.props.mini, true);
      assert.equal(smallPage.props.media, media);
      surface.props.onRestore();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.mini,
        false,
      );
      assert.equal(
        nodes.some((n) => n.type === "Button"),
        false,
        "video calls do not add a text button or toolbar",
      );
      assert.equal(
        nodes.some((n) => n.props?.accessibilityLabel === "画中画"),
        false,
        "inline controls start hidden",
      );
      nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.controlsVisible,
        true,
      );
      assert.equal(
        nodes.some((n) => n.props?.accessibilityLabel === "翻转摄像头"),
        false,
      );
      state.camera = true;
      nodes.length = 0;
      visit(render());
      nodes
        .find((n) => n.props?.accessibilityLabel === "翻转摄像头")
        .props.onPress();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(flips, 1);
      state.camera = false;
      const page = nodes.find((n) => n.type === "MeetingPage");
      const pictureInPicture = nodes.find(
        (n) =>
          n.type === "CompactIconButton" &&
          n.props.accessibilityLabel === "画中画",
      );
      assert.ok(
        pictureInPicture,
        "native video calls retain an on-screen minimization control",
      );
      systemStartResult = true;
      const nativeStart = Promise.withResolvers<boolean>();
      systemStartGate = nativeStart.promise;
      pictureInPicture.props.onPress();
      pipListener(false, false, undefined, true);
      nodes.length = 0;
      const starting = render();
      visit(starting);
      assert.equal(
        starting.props.modal,
        false,
        "chat appears as soon as AVKit accepts the animation, before didStart",
      );
      assert.equal(state.minimized, true);
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.dock,
        false,
      );
      nativeStart.resolve(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      systemStartGate = undefined;
      nodes.length = 0;
      visit(render());
      assert.equal(state.minimized, true);
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        true,
        "iOS reveals only the system PiP window",
      );
      const floatingPage = nodes.find((n) => n.type === "MeetingPage");
      assert.equal(floatingPage.props.mini, true);
      assert.equal(floatingPage.props.media, page.props.media);
      assert.equal(floatingPage.props.controller, page.props.controller);
      assert.equal(
        nodes.some((n) => n.type === "CompactIconButton"),
        false,
      );
      pipListener(false, true);
      nodes.length = 0;
      visit(render());
      assert.equal(state.minimized, false);
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.mini,
        false,
      );
      assert.equal(
        nodes.some((n) => n.props?.accessibilityLabel === "画中画"),
        false,
      );
      const failedStart = Promise.withResolvers<boolean>();
      systemStartGate = failedStart.promise;
      nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
      nodes.length = 0;
      visit(render());
      nodes
        .find((n) => n.props?.accessibilityLabel === "画中画")
        .props.onPress();
      pipListener(false, false, undefined, true);
      assert.equal(render().props.modal, false);
      failedStart.resolve(false);
      await new Promise<void>((resolve) => setImmediate(resolve));
      systemStartGate = undefined;
      nodes.length = 0;
      const failed = render();
      visit(failed);
      assert.equal(
        failed.props.modal,
        true,
        "a failed animation restores the meeting instead of leaving an invisible call",
      );
      assert.equal(state.minimized, false);
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        false,
      );
      controller.minimize();
      appState = "background";
      pipListener(true);
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        true,
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.systemPiP,
        true,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.hidden,
        true,
        "AVKit must not obscure chat",
      );
      assert.equal(render().props.modal, false);
      assert.equal(
        nodes.some((n) => n.type === "CompactIconButton"),
        false,
      );
      appState = "active";
      nodes.length = 0;
      visit(render());
      assert.equal(
        state.minimized,
        true,
        "opening the app preserves the minimized conversation",
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        true,
        "system media stays compact until AVKit stops",
      );
      pipListener(false, false, "compact");
      nodes.length = 0;
      visit(render());
      assert.equal(render().props.modal, false);
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.dock,
        false,
        "iOS never recreates an application call bar",
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.media,
        page.props.media,
      );
      appState = "background";
      pipListener(true);
      render();
      pipListener(false, true);
      nodes.length = 0;
      const expanding = render();
      visit(expanding);
      assert.equal(
        state.minimized,
        false,
        "restore does not wait for the application foreground event",
      );
      assert.equal(
        expanding.props.modal,
        true,
        "underlying application stays covered during expansion",
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        true,
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.systemPiP,
        false,
      );
      assert.deepEqual(
        foregroundChanges.at(-1),
        [true, undefined],
        "explicit expansion can precede AppState activation",
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.media,
        page.props.media,
        "restoration keeps the existing media runtime",
      );
      assert.equal(
        nodes.some((n) => n.type === "CompactIconButton"),
        false,
        "full-screen controls start hidden",
      );
      nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
      nodes.length = 0;
      visit(render());
      assert.ok(nodes.find((n) => n.props?.accessibilityLabel === "退出全屏"));
      const controls = nodes.find((n) => n.type === "MeetingPage").props
        .mediaControls;
      assert.equal(controls.props.style.top, 58);
      assert.equal(controls.props.style.right, 20);
      assert.ok(nodes.find((n) => n.props?.accessibilityLabel === "画中画"));
      nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.some((n) => n.type === "CompactIconButton"),
        false,
        "a second screen tap hides both controls",
      );
      // iOS sends a didStop notification after the explicit restore request.
      pipListener(false, false);
      assert.deepEqual(
        foregroundChanges.at(-1),
        [true, undefined],
        "iOS didStop must not stop capture during explicit expansion",
      );
      appState = "active";
      nodes.length = 0;
      const restored = render();
      visit(restored);
      assert.equal(state.minimized, false);
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        true,
        "system expansion restores full-screen video",
      );
      for (const mode of ["audio", "video"] as const) {
        for (const fullScreen of [false, true]) {
          for (const failureState of ["background", "active"]) {
            await t.test(
              `iOS automatic ${mode} PiP failure restores ${fullScreen ? "full-screen" : "normal"} presentation while ${failureState}`,
              () => {
                selected.media_mode = mode;
                appState = "active";
                pipListener(false, true);
                render();
                if (!fullScreen) {
                  render().props.onRequestClose();
                  render();
                }
                const starts = systemStarts;
                appState = "background";
                pipListener(false, false, undefined, true);
                assert.equal(render().props.modal, false);
                assert.equal(state.minimized, true);
                // Repeated willStart events must not replace the original UI
                // snapshot with the already-minimized transition state.
                pipListener(false, false, undefined, true);
                render();
                appState = failureState;
                pipListener(false, false);
                nodes.length = 0;
                const failed = render();
                visit(failed);
                assert.equal(
                  failed.props.modal,
                  true,
                  "automatic failure restores the meeting without a manual start promise",
                );
                assert.equal(state.minimized, false);
                const surface = nodes.find(
                  (n) => n.type === "FloatingMeetingSurface",
                );
                assert.equal(surface.props.fullScreen, fullScreen);
                assert.equal(surface.props.systemPiP, false);
                assert.equal(surface.props.mini, false);
                assert.equal(surface.props.dock, false);
                if (failureState === "background")
                  assert.deepEqual(
                    foregroundChanges.at(-1),
                    [false, true],
                    "restoring UI does not restart background camera capture",
                  );
                appState = "active";
                assert.equal(
                  render().props.modal,
                  true,
                  "returning to the app keeps the restored meeting visible",
                );
                pipListener(false, false);
                nodes.length = 0;
                visit(render());
                assert.equal(
                  nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
                  fullScreen,
                  "a later stop event does not overwrite the restored presentation",
                );
                assert.equal(
                  systemStarts,
                  starts,
                  "exercise native automatic startup without the manual recovery path",
                );
              },
            );
          }
        }
      }
      await t.test(
        "iOS closing a successfully started automatic PiP does not restore the meeting",
        () => {
          appState = "active";
          pipListener(false, true);
          render();
          appState = "background";
          pipListener(false, false, undefined, true);
          render();
          pipListener(true);
          render();
          pipListener(false, false);
          assert.equal(state.minimized, true);
          appState = "active";
          assert.equal(
            render().props.modal,
            false,
            "a user close after didStart is not a startup failure",
          );
        },
      );
      await t.test(
        "iOS automatic PiP failure cannot restore a replaced meeting",
        () => {
          pipListener(false, true);
          render();
          appState = "background";
          pipListener(false, false, undefined, true);
          render();
          state.selected = { ...selected, id: "replacement-meeting" };
          pipListener(false, false);
          nodes.length = 0;
          visit(render());
          assert.equal(state.minimized, true);
          assert.equal(
            nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
            false,
          );
          state.selected = selected;
          appState = "active";
        },
      );
      selected.media_mode = "video";
      pipListener(false, true);
      render();
      selected.kind = "meeting";
      systemStartResult = true;
      for (const os of ["android", "ios"]) {
        const previousStarts = systemStarts;
        platform = os;
        nodes.length = 0;
        visit(render());
        nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
        nodes.length = 0;
        visit(render());
        nodes
          .find((n) => n.props?.accessibilityLabel === "画中画")
          .props.onPress();
        assert.equal(
          systemStarts - previousStarts,
          os === "ios" ? 1 : 0,
          "iOS starts AVKit before backgrounding; Android keeps its Activity in chat",
        );
        if (os === "ios") {
          nodes.length = 0;
          visit(render());
          assert.equal(
            state.minimized,
            false,
            "the source remains visible until AVKit starts",
          );
          assert.equal(
            nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
            false,
          );
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(
          state.minimized,
          true,
          "meeting PiP reveals the underlying chat immediately",
        );
        nodes.length = 0;
        visit(render());
        assert.equal(render().props.modal, false);
        const surface = nodes.find((n) => n.type === "FloatingMeetingSurface");
        assert.equal(surface.props.mini, os === "android");
        assert.equal(
          surface.props.dock,
          false,
          "a system window never has a second return bar",
        );
        assert.equal(surface.props.hidden, os === "ios");
        assert.equal(
          nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
          os === "ios",
        );
        assert.equal(
          nodes.find((n) => n.type === "MeetingPage").props.systemPiP,
          os === "ios",
        );
        if (os === "ios") pipListener(false, true);
        controller.restore();
        render();
      }
      platform = "ios";
      pipListener(true);
      assert.equal(render().props.modal, false);
      pipListener(false, true);
      render();
      selected.kind = "meeting";
      restored.props.onRequestClose();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
        "leaving full-screen returns to meeting controls",
      );
      assert.equal(state.minimized, false);
      assert.equal(leaves, 0);
      controller.minimize();
      pipListener(true);
      render();
      pipListener(false, false);
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.dock,
        false,
        "closing system PiP does not create an application call bar",
      );
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
      );
      for (const restore of [undefined, false]) {
        appState = "background";
        controller.minimize();
        pipListener(true);
        render();
        assert.deepEqual(foregroundChanges.at(-1), [true, undefined]);
        pipListener(false, restore);
        nodes.length = 0;
        visit(render());
        assert.deepEqual(
          foregroundChanges.at(-1),
          [false, true],
          "closing Android or iOS PiP in the background stops camera capture",
        );
        assert.equal(
          state.minimized,
          true,
          "dismissal must not restore full-screen",
        );
        assert.equal(
          nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
          false,
        );
        assert.equal(
          nodes.find((n) => n.type === "FloatingMeetingSurface").props
            .systemPiP,
          false,
        );
      }
      appState = "active";
      pipListener(true);
      render();
      pipListener(false);
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
        "iOS needs an explicit expansion intent",
      );
      assert.equal(state.minimized, true);
      platform = "android";
      pipListener(true);
      render();
      pipListener(false);
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
        "Android app return also preserves the inline window",
      );
      assert.equal(state.minimized, true);
      assert.equal(render().props.modal, false);
      pipListener(false, true, "fullScreen");
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        true,
        "explicit full-screen intent still expands",
      );
      assert.deepEqual(foregroundChanges.at(-1), [true, undefined]);
      platform = "ios";
      render().props.onRequestClose();
      selected.media_mode = "audio";
      controller.restore();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.some((n) => n.props?.accessibilityLabel === "画中画"),
        false,
        "audio PiP starts hidden too",
      );
      assert.equal(
        nodes.find((n) => n.type === "AppHeader").props.actions,
        undefined,
        "audio header has no permanent PiP action",
      );
      nodes.find((n) => n.type === "MeetingPage").props.onToggleControls();
      nodes.length = 0;
      visit(render());
      assert.ok(nodes.find((n) => n.props?.accessibilityLabel === "全屏会议"));
      nodes
        .find((n) => n.props?.accessibilityLabel === "画中画")
        .props.onPress();
      await new Promise<void>((resolve) => setImmediate(resolve));
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        true,
        "audio uses the same single AVKit window",
      );
      appState = "background";
      pipListener(true);
      render();
      pipListener(false, true, "compact");
      assert.deepEqual(
        foregroundChanges.at(-1),
        [false, true],
        "the background audio dock does not keep camera capture foregrounded",
      );
      nodes.length = 0;
      visit(render());
      const audioDock = nodes.find((n) => n.type === "FloatingMeetingSurface");
      assert.equal(
        audioDock.props.dock,
        false,
        "iOS audio meetings do not have an application call bar",
      );
      assert.equal(
        audioDock.props.onCompact,
        undefined,
        "iOS exposes no collapse-to-bar control",
      );
      assert.equal(audioDock.props.fullScreen, false);
      assert.equal(state.minimized, true);
      assert.equal(
        nodes.some((n) => n.props?.accessibilityLabel === "画中画"),
        false,
      );
      pipListener(false, true, "fullScreen");
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        true,
      );
      assert.equal(state.minimized, false);
      assert.equal(leaves, 0, "PiP intents never leave the meeting");
      // Remote end must restore the normal page from either full-screen or
      // system PiP, with an on-screen way back to chat.
      state.sessions = [];
      selected.status = "ended";
      state.mediaActive = false;
      render();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "AppHeader").props.title,
        "会议详情",
      );
      assert.equal(leaves, 0, "remote end does not issue a second leave");
      selected.status = "active";
      state.mediaActive = true;
      render();
      pipListener(true);
      render();
      selected.status = "ended";
      state.mediaActive = false;
      render();
      nodes.length = 0;
      visit(render());
      assert.equal(
        nodes.find((n) => n.type === "MeetingPage").props.fullScreen,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        false,
      );
      assert.equal(state.minimized, false);
      selected.status = "active";
      state.mediaActive = true;
      render();
      state.sessions = [];
      const retired = {
        ...selected.connection!,
        status: "left",
        connection_phase: "left" as const,
        left_reason: "superseded",
      };
      selected.connection = retired;
      selected.connections = [
        retired,
        {
          ...retired,
          id: "other-device",
          status: "connected",
          connection_phase: "connected",
          left_reason: undefined,
        },
      ];
      selected.lease = {
        session_id: selected.id,
        connection_id: "other-device",
        status: "active",
      };
      state.mediaActive = false;
      pipListener(true);
      render();
      nodes.length = 0;
      const transferred = render();
      visit(transferred);
      assert.equal(
        state.selected,
        null,
        "takeover closes the old meeting page",
      );
      assert.equal(
        transferred.props.modal,
        false,
        "chat becomes accessible after takeover",
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.systemPiP,
        false,
      );
      assert.equal(
        nodes.find((n) => n.type === "FloatingMeetingSurface").props.mini,
        false,
      );
      assert.equal(
        leaves,
        0,
        "the retired device must not send leave against its replacement",
      );
    }
    if (!owns && !passive) {
      const find = (node: any, type: string): any => {
        if (!node || typeof node !== "object") return undefined;
        if (node.type === type) return node;
        const children = [node.props?.children].flat();
        return children.map((child) => find(child, type)).find(Boolean);
      };
      assert.equal(
        find(render(), "MeetingPage").props.visible,
        false,
        "the same invitation can stay minimized",
      );
      incoming.version++;
      assert.equal(
        find(render(), "MeetingPage").props.visible,
        false,
        "snapshot updates must not reopen a dismissed invitation",
      );
      incoming.invitations.push({
        ...incoming.invitations[0]!,
        id: "other-user-invitation",
        user_id: "someone-else",
      });
      assert.equal(
        find(render(), "MeetingPage").props.visible,
        false,
        "another participant's invitation must not reset dismissal",
      );
      incoming.invitations[0]!.id = "replacement-invitation";
      assert.equal(
        find(render(), "MeetingPage").props.session,
        incoming,
        "a new invitation on the same meeting must reopen controls",
      );
      (() => {
        const current = render();
        const content = [current.props.children.props.children]
          .flat()
          .find((n: any) => n?.props?.onAccessibilityEscape);
        content.props.onAccessibilityEscape();
      })();
      assert.equal(find(render(), "MeetingPage").props.visible, false);
      state.sessions = [];
      state.selected = null;
      const expired = render();
      assert.equal(state.minimized, true);
      assert.equal(
        expired.props.modal,
        false,
        "an expired invitation must leave chat accessible",
      );
      const expiredSurface = find(expired, "FloatingMeetingSurface");
      assert.equal(
        expiredSurface.props.dock,
        false,
        "an expired minimized invitation must not leave a phantom return bar",
      );
      assert.equal(expiredSurface.props.hidden, true);
      assert.equal(find(expired, "MeetingPage").props.visible, false);
      const later = snapshot({
        ...incoming,
        id: "later-call",
        invitations: [{ ...incoming.invitations[0]!, id: "later-invitation" }],
      });
      state.sessions = [later];
      assert.equal(
        find(render(), "MeetingPage").props.session,
        later,
        "a later call must reopen controls after the previous call disappears",
      );
      assert.equal(leaves, 0);
    }
  });
