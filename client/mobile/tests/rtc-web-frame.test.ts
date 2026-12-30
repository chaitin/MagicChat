import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function allNodes(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(allNodes);
  if (!node || typeof node !== "object") return [];
  return [node, ...allNodes(node.props?.children)];
}
const code = ts.transpileModule(
  readFileSync(
    new URL("../src/features/rtc/meeting-web-frame.tsx", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

for (const [protocol, origin, embedded] of [
  ["https:", "http://10.10.4.141:18085", false],
  ["http:", "http://10.10.4.141:18085", true],
  ["https:", "https://meet.example", true],
] as const) {
  test(`mobile Web meeting frame: ${protocol} chat and ${origin}`, () => {
    const effects: (() => unknown)[] = [];
    let closed = 0;
    let receive: (event: any) => void = () => {};
    const refs: any[] = [],
      activities: boolean[] = [];
    const jsx = (type: unknown, props: unknown) => ({ type, props });
    const exports: any = {};
    const host = `${protocol}//chat.example`;
    runInNewContext(code, {
      exports,
      URL,
      location: { protocol, origin: host },
      window: {
        addEventListener(_name: string, fn: (event: any) => void) {
          receive = fn;
        },
        removeEventListener() {},
      },
      setTimeout() {
        throw new Error("fallback must not wait for a missing iframe");
      },
      require(name: string) {
        if (name.startsWith("@hugeicons/core-free-icons/"))
          return { default: name };
        if (name === "react")
          return {
            useRef: (current: unknown) => {
              const ref = { current };
              refs.push(ref);
              return ref;
            },
            useState: (initial: unknown) => [initial, () => {}],
            useEffect: (fn: () => unknown) => effects.push(fn),
          };
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
        if (name === "@/components/buttons/compact-icon-button")
          return { CompactIconButton: "IconButton" };
        if (name === "@/components/feedback/meeting-loading-state")
          return { MeetingLoadingState: "MeetingLoadingState" };
        if (name === "@/components/icons/integration-icons")
          return { PictureInPicture2: "PictureInPicture2" };
        if (name === "@/xgui")
          return { useXGUITheme: () => ({ colors: {} }), XGUIButton: "Button" };
        if (name === "../../../../shared/meeting-window-drag")
          return { bindMeetingWindowDrag: () => () => {} };
        throw new Error("Unexpected import: " + name);
      },
    });
    const url = `${origin}/?conversation_id=group&media_mode=video`;
    const tree = exports.MeetingWebFrame({
      url,
      onClose: () => closed++,
      onActivity: (active: boolean) => activities.push(active),
    });
    for (const effect of effects) effect();
    const children = tree.props.children.filter(Boolean);
    if (embedded) {
      const frame = allNodes(tree).find(
        (child: any) => child.type === "iframe",
      );
      assert.ok(frame);
      assert.equal(
        new URL(frame.props.src).searchParams.get("embed_origin"),
        host,
      );
      const source = {};
      refs[0].current = { contentWindow: source };
      const status = (
        originValue: string,
        sourceValue: unknown,
        active: unknown,
      ) =>
        receive({
          origin: originValue,
          source: sourceValue,
          data: { kind: "magicmeet:status", active },
        });
      status("https://evil.test", source, true);
      status(origin, {}, true);
      status(origin, source, "false");
      assert.deepEqual(activities, []);
      status(origin, source, true);
      status(origin, source, false);
      assert.deepEqual(activities, [true, false]);
    } else {
      assert.ok(children.every((child: any) => child.type !== "iframe"));
      assert.match(
        children.find((child: any) => child.type === "p").props.children,
        /无法嵌入 HTTPS 页面/,
      );
      const link = children.find((child: any) => child.type === "a");
      assert.equal(link.props.href, url);
      assert.equal(link.props.target, "_blank");
      assert.equal(link.props.rel, "noopener noreferrer");
      children.find((child: any) => child.type === "Button").props.onPress();
      assert.equal(closed, 1);
    }
  });
}

test("mobile Web hides during cleanup but keeps its guard through timeout and retry", () => {
  const states: any[] = [],
    refs: any[] = [],
    effects: any[] = [];
  let cursor = 0,
    refCursor = 0,
    effectCursor = 0;
  let receive: (event: any) => void = () => {};
  const timers = new Map<number, () => void>();
  let timerID = 0;
  const changes: boolean[] = [],
    activities: boolean[] = [];
  const exports: any = {};
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  runInNewContext(code, {
    exports,
    URL,
    location: { protocol: "https:", origin: "https://chat.test" },
    window: {
      addEventListener: (_: string, fn: any) => {
        receive = fn;
      },
      removeEventListener() {},
    },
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
          useRef(initial: unknown) {
            const i = refCursor++;
            return (refs[i] ??= { current: initial });
          },
          useState(initial: unknown) {
            const i = cursor++;
            if (!(i in states)) states[i] = initial;
            return [
              states[i],
              (v: any) => {
                states[i] = typeof v === "function" ? v(states[i]) : v;
              },
            ];
          },
          useEffect(fn: () => any, deps: unknown[]) {
            const i = effectCursor++,
              old = effects[i];
            if (!old || deps.some((v, j) => old.deps[j] !== v)) {
              old?.cleanup?.();
              effects[i] = { deps, cleanup: fn() };
            }
          },
        };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "@/components/buttons/compact-icon-button")
        return { CompactIconButton: "IconButton" };
      if (name === "@/components/feedback/meeting-loading-state")
        return { MeetingLoadingState: "MeetingLoadingState" };
      if (name === "@/components/icons/integration-icons")
        return { PictureInPicture2: "PictureInPicture2" };
      if (name === "@/xgui")
        return { useXGUITheme: () => ({ colors: {} }), XGUIButton: "Button" };
      if (name === "../../../../shared/meeting-window-drag")
        return { bindMeetingWindowDrag: () => () => {} };
      throw new Error(name);
    },
  });
  const source = {};
  const props = {
    url: "https://meet.test/",
    onClose() {},
    onActivity: (active: boolean) => activities.push(active),
    onClosing: (closing: boolean) => changes.push(closing),
  };
  const render = () => {
    cursor = refCursor = effectCursor = 0;
    return exports.MeetingWebFrame(props);
  };
  let tree = render();
  refs[0].current = { contentWindow: source };
  const send = (kind: string, data = {}, origin = "https://meet.test") =>
    receive({ origin, source, data: { kind, ...data } });
  send("magicmeet:closing", {}, "https://evil.test");
  assert.deepEqual(changes, []);
  send("magicmeet:closing");
  tree = render();
  assert.equal(tree.props.style.display, "none");
  assert.ok(allNodes(tree).some((n: any) => n?.type === "iframe"));
  send("magicmeet:status", { active: false });
  assert.deepEqual(activities, []);
  [...timers.values()][0]();
  tree = render();
  assert.equal(tree.props.style.display, "flex");
  assert.deepEqual(
    changes,
    [true],
    "timeout must not release provider cleanup ownership",
  );
  send("magicmeet:close-failed");
  tree = render();
  assert.equal(tree.props.style.display, "flex");
  assert.deepEqual(changes, [true]);
  send("magicmeet:closing");
  tree = render();
  assert.equal(tree.props.style.display, "none");
  assert.ok(changes.every(Boolean));
});
