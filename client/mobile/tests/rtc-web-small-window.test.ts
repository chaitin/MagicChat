import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(
    new URL("../src/features/rtc/meeting-web-frame.tsx", import.meta.url),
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
test("mobile browser keeps the same meeting page visible in small playback and validates host messages", () => {
  const states: any[] = [],
    refs: any[] = [],
    effects: any[] = [];
  let si = 0,
    ri = 0,
    ei = 0,
    dirty = false,
    bound = 0;
  let pending: (() => void)[] = [];
  let tapSmall: () => void = () => {};
  const listeners = new Set<(event: any) => void>();
  const messages: any[] = [];
  const contentWindow = {
    postMessage: (...args: any[]) => messages.push(args),
  };
  const exports: any = {};
  runInNewContext(code, {
    exports,
    URL,
    location: { protocol: "https:", origin: "https://chat.test" },
    setTimeout,
    clearTimeout,
    window: {
      addEventListener: (_name: string, fn: any) => listeners.add(fn),
      removeEventListener: (_name: string, fn: any) => listeners.delete(fn),
    },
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
                states[i] = v;
                dirty = true;
              },
            ];
          },
          useRef(value: any) {
            return (refs[ri++] ??= { current: value });
          },
          useEffect(fn: any, deps: any[]) {
            const i = ei++,
              previous = effects[i];
            if (
              !previous ||
              deps.some((d, j) => !Object.is(d, previous.deps[j]))
            )
              pending.push(() => {
                previous?.cleanup?.();
                effects[i] = { deps, cleanup: fn() };
              });
          },
        };
      if (name === "react/jsx-runtime")
        return {
          jsx: (type: any, props: any) => ({ type, props }),
          jsxs: (type: any, props: any) => ({ type, props }),
        };
      if (name === "@/components/buttons/compact-icon-button")
        return { CompactIconButton: "IconButton" };
      if (name === "@/components/feedback/meeting-loading-state")
        return { MeetingLoadingState: "MeetingLoadingState" };
      if (name === "@/components/icons/integration-icons")
        return { PictureInPicture2: "PictureInPicture2" };
      if (name === "@/xgui")
        return { useXGUITheme: () => ({ colors: {} }), XGUIButton: "Button" };
      if (name.endsWith("meeting-window-drag"))
        return {
          bindMeetingWindowDrag: (
            _panel: unknown,
            _handle: unknown,
            onTap: () => void,
          ) => {
            tapSmall = onTap;
            bound++;
            return () => bound--;
          },
        };
      throw new Error(name);
    },
  });
  let tree: any;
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
      tree = exports.MeetingWebFrame({
        url: "https://meet.test/",
        onClose: close,
      });
      for (const n of nodes(tree))
        if (n.props?.ref)
          n.props.ref.current ??= n.type === "iframe" ? { contentWindow } : {};
      pending.forEach((effect) => effect());
      if (!dirty) return;
    }
    throw new Error("did not settle");
  };
  let closed = 0;
  const close = () => {
    closed++;
  };
  const send = (origin: string, source: any, data: any) => {
    [...listeners].forEach((fn) => fn({ origin, source, data }));
    render();
  };
  render();
  const frame = nodes(tree).find((n) => n.type === "iframe").props.ref.current;
  send("https://evil.test", contentWindow, {
    kind: "magicmeet:status",
    active: true,
    media_mode: "video",
  });
  assert.equal(
    nodes(tree).some((n) => n.props?.children === "小窗播放"),
    false,
  );
  send("https://meet.test", contentWindow, {
    kind: "magicmeet:status",
    active: true,
    media_mode: "video",
  });
  assert.equal(
    nodes(tree).some((n) => n.props?.children === "小窗播放"),
    false,
  );
  send("https://meet.test", contentWindow, {
    kind: "magicmeet:presentation-request",
    mode: "mini",
  });
  assert.equal(
    nodes(tree).find((n) => n.type === "iframe").props.ref.current,
    frame,
  );
  assert.equal(
    nodes(tree).find((n) => n.type === "iframe").props.style.position,
    "absolute",
  );
  assert.equal(bound, 1);
  assert.equal(messages.at(-1)[0].mode, "mini");
  assert.equal(
    nodes(tree).some(
      (n) => n.type === "button" && n.props["aria-label"] === "返回完整会议",
    ),
    false,
  );
  tapSmall();
  render();
  assert.ok(
    nodes(tree).find(
      (n) => n.type === "button" && n.props["aria-label"] === "返回完整会议",
    ),
  );
  send(
    "https://meet.test",
    {},
    { kind: "magicmeet:presentation-request", mode: "full" },
  );
  assert.equal(bound, 1);
  send("https://meet.test", contentWindow, {
    kind: "magicmeet:presentation-request",
    mode: "full",
  });
  assert.equal(bound, 0);
  assert.equal(messages.at(-1)[0].mode, "full");
  send("https://meet.test", contentWindow, {
    kind: "magicmeet:presentation-request",
    mode: "mini",
  });
  send("https://meet.test", contentWindow, {
    kind: "magicmeet:status",
    active: false,
  });
  assert.equal(bound, 0);
  assert.equal(closed, 0);
  effects.forEach((effect) => effect.cleanup?.());
});
