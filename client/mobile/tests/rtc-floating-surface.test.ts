import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(
    new URL(
      "../src/features/rtc/floating-meeting-surface.tsx",
      import.meta.url,
    ),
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
test("native small video distinguishes tap from drag, hides controls, and stays reachable after rotation", () => {
  const keyboard = new Map<string, (event?: any) => void>();
  const states: any[] = [],
    refs: any[] = [],
    effects: any[] = [],
    timers = new Map<number, () => void>();
  let si = 0,
    ri = 0,
    ei = 0,
    dirty = false,
    responder: any,
    timerID = 0;
  let pending: (() => void)[] = [];
  let viewport = { width: 390, height: 844 },
    insets = { left: 0, right: 0, top: 44, bottom: 34 };
  const exports: any = {};
  runInNewContext(code, {
    exports,
    setTimeout: (fn: () => void) => {
      timers.set(++timerID, fn);
      return timerID;
    },
    clearTimeout: (id: number) => timers.delete(id),
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react")
        return {
          useState(value: any) {
            const i = si++;
            if (!(i in states)) states[i] = value;
            return [
              states[i],
              (v: any) => {
                states[i] = typeof v === "function" ? v(states[i]) : v;
                dirty = true;
              },
            ];
          },
          useRef(value: any) {
            return (refs[ri++] ??= { current: value });
          },
          useCallback: (fn: any) => fn,
          useLayoutEffect: (fn: () => unknown) => {
            pending.push(fn);
          },
          useMemo: (fn: any) => fn(),
          useEffect(fn: any, deps: any[]) {
            const i = ei++,
              previous = effects[i];
            if (
              !previous ||
              deps.some((d, j) => !Object.is(d, previous.deps[j]))
            ) {
              pending.push(() => {
                previous?.cleanup?.();
                effects[i] = { deps, cleanup: fn() };
              });
            }
          },
        };
      if (name === "react/jsx-runtime")
        return {
          jsx: (type: any, props: any) => ({ type, props }),
          jsxs: (type: any, props: any) => ({ type, props }),
        };
      if (name === "react-native")
        return {
          View: "View",
          Pressable: "Pressable",
          Keyboard: {
            addListener: (name: string, fn: (event?: any) => void) => {
              keyboard.set(name, fn);
              return {
                remove() {
                  keyboard.delete(name);
                },
              };
            },
          },
          StyleSheet: { absoluteFill: { position: "absolute", inset: 0 } },
          useWindowDimensions: () => viewport,
          PanResponder: {
            create: (config: any) => {
              responder = config;
              return { panHandlers: config };
            },
          },
        };
      if (name === "react-native-safe-area-context")
        return { useSafeAreaInsets: () => insets };
      if (name === "@/components/icons/integration-icons")
        return { Maximize2: "Maximize", Minimize2: "Minimize", Phone: "Phone" };
      if (name === "@/components/mi-sans-text") return { Text: "Text" };
      throw new Error(name);
    },
  });
  const child = { originalMeetingPage: true };
  let mini = true,
    dock = false,
    systemPiP = false,
    hidden = false,
    restored = 0,
    tree: any;
  const nodes = (n: any): any[] =>
    Array.isArray(n)
      ? n.flatMap(nodes)
      : !n || typeof n !== "object"
        ? []
        : [n, ...nodes(n.props?.children)];
  const render = () => {
    for (let i = 0; i < 10; i++) {
      si = ri = ei = 0;
      dirty = false;
      pending = [];
      tree = exports.FloatingMeetingSurface({
        mini,
        dock,
        systemPiP,
        hidden,
        children: child,
        backgroundColor: "white",
        onRestore: () => restored++,
        onCompact: () => {
          mini = false;
          dock = true;
        },
        onAccessibilityEscape() {},
      });
      pending.forEach((effect) => effect());
      if (!dirty) return;
    }
  };
  const tap = () => {
    nodes(tree)
      .find(
        (n) =>
          n.type === "Pressable" &&
          ["返回通话", "显示小窗控制"].includes(n.props?.accessibilityLabel),
      )
      .props.onPress();
    render();
  };
  render();
  assert.equal(tree.props.style.height, 180);
  const restingTop = tree.props.style.top;
  keyboard.get("keyboardDidShow")!({ endCoordinates: { screenY: 400 } });
  render();
  assert.ok(
    tree.props.style.top + tree.props.style.height <= 392,
    "the window must stay above the keyboard",
  );
  keyboard.get("keyboardDidHide")!();
  render();
  assert.equal(
    tree.props.style.top,
    restingTop,
    "keyboard dismissal restores the previous position",
  );
  assert.equal(
    nodes(tree).some((n) => n.props?.accessibilityLabel === "返回完整会议"),
    false,
  );
  tap();
  assert.equal(
    nodes(tree).some((n) => n.props?.accessibilityLabel === "开启系统画中画"),
    false,
  );
  assert.equal(restored, 0);
  assert.ok(
    nodes(tree).find((n) => n.props?.accessibilityLabel === "返回完整会议"),
  );
  tap();
  assert.equal(
    nodes(tree).some((n) => n.props?.accessibilityLabel === "返回完整会议"),
    false,
    "a second tap hides the controls",
  );
  assert.equal(restored, 0, "tapping the inline window never expands it");
  tap();
  for (const fn of timers.values()) fn();
  render();
  assert.equal(
    nodes(tree).some((n) => n.props?.accessibilityLabel === "返回完整会议"),
    false,
  );
  assert.equal(responder.onStartShouldSetPanResponder(), false);
  assert.equal(
    responder.onMoveShouldSetPanResponder({}, { dx: 2, dy: 1 }),
    false,
  );
  assert.equal(
    responder.onMoveShouldSetPanResponder({}, { dx: 20, dy: 0 }),
    true,
  );
  responder.onPanResponderGrant();
  responder.onPanResponderMove({}, { dx: 10000, dy: 10000 });
  responder.onPanResponderRelease();
  render();
  assert.equal(tree.props.style.left, 62);
  assert.equal(tree.props.style.top, 622);
  assert.equal(
    nodes(tree).some((n) => n.props?.accessibilityLabel === "返回完整会议"),
    false,
    "dragging must not reveal or activate return",
  );
  assert.equal(restored, 0);
  assert.equal(tree.props.children[0].props.children, child);
  viewport = { width: 844, height: 390 };
  insets = { left: 44, right: 44, top: 0, bottom: 21 };
  render();
  assert.ok(tree.props.style.left >= 52);
  assert.ok(tree.props.style.top + tree.props.style.height <= 361);
  tap();
  nodes(tree)
    .find((n) => n.props?.accessibilityLabel === "返回完整会议")
    .props.onPress();
  assert.equal(restored, 1);
  nodes(tree)
    .find((n) => n.props?.accessibilityLabel === "收起为通话条")
    .props.onPress();
  render();
  assert.equal(
    tree.props.style.height,
    48,
    "audio can shrink from PiP to the original compact dock",
  );
  dock = false;
  mini = false;
  render();
  assert.equal(tree.props.children[0].props.children, child);
  assert.equal(tree.props.style.flex, 1);
  hidden = true;
  render();
  assert.ok(
    tree.props.style.left < -viewport.width,
    "preloaded meeting remains measured offscreen",
  );
  assert.equal(tree.props.style.width, viewport.width);
  assert.equal(tree.props.pointerEvents, "none");
  assert.equal(tree.props.accessibilityElementsHidden, true);
  assert.equal(tree.props.importantForAccessibility, "no-hide-descendants");
  assert.equal(
    tree.props.style.display,
    undefined,
    "Android WebView must keep loading while prewarmed",
  );
  hidden = false;
  systemPiP = true;
  render();
  assert.equal(
    tree.props.style.paddingTop,
    0,
    "system PiP has no safe-area strip",
  );
  assert.equal(tree.props.style.backgroundColor, "#202020");
  systemPiP = false;
  dock = true;
  render();
  assert.equal(tree.props.style.height, 48);
  assert.equal(
    tree.props.children[0].props.style.display,
    undefined,
    "audio PiP source remains mounted while using the compact dock",
  );
  assert.equal(tree.props.children[0].props.style.width, viewport.width);
  assert.equal(tree.props.children[0].props.children, child);
  tap();
  assert.equal(restored, 2, "audio dock returns in one tap");
  effects.forEach((effect) => effect?.cleanup?.());
});
