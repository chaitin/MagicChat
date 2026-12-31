import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { nativeModalPresentation } from "../src/xgui/components/xgui-native-modal-state.ts";
import * as conversationRoutes from "../src/navigation/conversations.ts";

const compile = (path: string) =>
  ts.transpileModule(
    readFileSync(new URL("../src/" + path, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;

function harness() {
  const code = compile("xgui/components/xgui-overlay-host.tsx");
  const instances = new Map<string, any[]>();
  const backListeners = new Set<() => boolean>();
  let slots: any[] = [],
    cursor = 0,
    context: any;
  const memo = (fn: () => any, deps: unknown[]) => {
    const index = cursor++,
      old = slots[index];
    if (!old || deps.some((value, i) => value !== old.deps[i]))
      slots[index] = { deps, value: fn() };
    return slots[index].value;
  };
  const effect = (fn: () => any, deps: unknown[]) => {
    const index = cursor++,
      old = slots[index];
    if (!old || deps.some((value, i) => value !== old.deps[i])) {
      old?.cleanup?.();
      slots[index] = { deps, cleanup: fn() };
    }
  };
  const navigated: unknown[] = [];
  const router = {
    dismissTo: (href: unknown) => navigated.push(href),
    back: () => navigated.push("back"),
    push: (href: unknown) => navigated.push(href),
  };
  const exports: any = {};
  const jsx = (type: any, props: any, key: any) => ({ type, props, key });
  const requireModule = (name: string): any => {
    if (name === "expo-router") return { useRouter: () => router };
    if (name === "@/navigation/conversations") return conversationRoutes;
    if (name === "@/xgui/components/xgui-native-modal-state")
      return { nativeModalPresentation };
    if (name === "@/xgui/components/xgui-overlay-host") return exports;
    if (name === "./xgui-native-modal-state")
      return { nativeModalPresentation };
    if (name === "react")
      return {
        createContext: () => ({ Provider: "Provider" }),
        useContext: () => context,
        useState(initial: any) {
          const index = cursor++,
            owned = slots;
          if (!(index in owned))
            owned[index] = typeof initial === "function" ? initial() : initial;
          return [
            owned[index],
            (next: any) => {
              owned[index] =
                typeof next === "function" ? next(owned[index]) : next;
            },
          ];
        },
        useCallback: (fn: any, deps: unknown[]) => memo(() => fn, deps),
        useMemo: memo,
        useEffect: effect,
        useLayoutEffect: effect,
        useImperativeHandle() {},
        useRef(initial: any) {
          const index = cursor++;
          return (slots[index] ??= { current: initial });
        },
      };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react-native")
      return {
        View: "View",
        BackHandler: {
          addEventListener: (_: string, handler: () => boolean) => {
            backListeners.add(handler);
            return { remove: () => backListeners.delete(handler) };
          },
        },
        StyleSheet: {
          absoluteFill: { position: "absolute" },
          create: (value: any) => value,
        },
      };
    throw new Error(name);
  };
  runInNewContext(code, { exports, require: requireModule });
  const navigation: any = {};
  runInNewContext(compile("navigation/use-conversation-back.ts"), {
    exports: navigation,
    require: requireModule,
  });
  const render = (id: string, component: any, props: any) => {
    slots = instances.get(id) ?? [];
    instances.set(id, slots);
    cursor = 0;
    return component(props);
  };
  return {
    navigated,
    conversation(isFocused: boolean) {
      return render(
        "conversation",
        () =>
          navigation.useConversationBack(isFocused, () => {
            router.dismissTo(
              conversationRoutes.buildConversationHref("parent"),
            );
            return true;
          }),
        {},
      );
    },
    back() {
      return [...backListeners].reverse().some((handler) => handler());
    },
    overlay(id: string, props: any) {
      return render(id, exports.XGUIOverlay, props);
    },
    host() {
      const result = render("host", exports.XGUIOverlayHost, {
        children: "ChatNavigator",
      });
      context = result.props.value;
      const [background, layers] = result.props.children.props.children;
      return { background, layers: [...layers] as any[] };
    },
    unmount(id: string) {
      for (const slot of instances.get(id) ?? []) slot?.cleanup?.();
      instances.delete(id);
    },
  };
}

test("incoming call is above an open sheet and menu, including a later menu, with lower input isolated", () => {
  const h = harness();
  h.host();
  h.overlay("sheet", { children: "ActionSheet", priority: 0 });
  h.overlay("menu", { children: "PopoverMenu", priority: 100_000 });
  const page = { type: "MeetingPage" };
  h.overlay("call", { children: page, priority: 1_000_000, modal: true });
  h.overlay("late-menu", { children: "LaterMenu", priority: 100_000 });
  const { background, layers } = h.host();
  assert.deepEqual(
    layers.map((layer) => layer.props.children),
    ["ActionSheet", "PopoverMenu", "LaterMenu", page],
  );
  assert.equal(background.props.children, "ChatNavigator");
  for (const layer of [background, ...layers.slice(0, -1)]) {
    assert.equal(layer.props.pointerEvents, "none");
    assert.equal(layer.props.accessibilityElementsHidden, true);
    assert.equal(layer.props.importantForAccessibility, "no-hide-descendants");
  }
  assert.equal(nativeModalPresentation.getSnapshot(), true);
  const call = layers.at(-1)!;
  assert.equal(call.props.pointerEvents, "box-none");
  assert.equal(call.props.accessibilityViewIsModal, true);
  assert.equal(call.props.accessibilityElementsHidden, false);
  assert.ok(
    call.props.style.at(-1).zIndex > layers[1].props.style.at(-1).zIndex,
  );
  h.unmount("call");
  assert.equal(nativeModalPresentation.getSnapshot(), false);
});

test("Android Back follows overlay priority after background callbacks update", () => {
  const h = harness();
  const closed: string[] = [];
  const overlay = (id: string, priority: number, modal = false) =>
    h.overlay(id, {
      children: id,
      priority,
      modal,
      onRequestClose: () => closed.push(id),
    });
  h.host();
  assert.equal(h.back(), false, "navigation handles Back without an overlay");
  overlay("sheet", 0);
  overlay("menu", 100_000);
  overlay("call", 1_000_000, true);
  h.host();
  // Reproduce a sheet/menu rerender after the call's Back handling is ready.
  overlay("sheet", 0);
  overlay("menu", 100_000);
  overlay("late-menu", 100_000);
  h.host();
  assert.equal(h.back(), true);
  assert.deepEqual(closed, ["call"]);
  h.overlay("call", { children: "minimized-call", priority: 1_000_000 });
  h.host();
  h.back();
  assert.deepEqual(closed, ["call", "late-menu"]);
  overlay("call", 1_000_000, true);
  h.host();
  h.back();
  assert.deepEqual(closed, ["call", "late-menu", "call"]);
  h.unmount("call");
  h.unmount("late-menu");
  h.host();
  h.back();
  assert.equal(closed.at(-1), "menu");
  h.unmount("menu");
  h.unmount("sheet");
  h.host();
  assert.equal(h.back(), false);
  h.unmount("host");
});

test("a refocused topic page yields Back to an unchanged call overlay", () => {
  const h = harness();
  h.host();
  h.conversation(true);
  let minimized = 0;
  const page = { type: "MeetingPage" };
  h.overlay("call", {
    children: page,
    priority: 1_000_000,
    modal: true,
    onRequestClose: () => minimized++,
  });
  h.host();
  // Finishing a background forward refocuses the topic after the host's
  // listener is registered. Do not update the host or its entries afterwards.
  h.conversation(false);
  h.conversation(true);
  assert.equal(h.back(), true);
  assert.equal(minimized, 1);
  assert.deepEqual(h.navigated, []);
  h.overlay("call", { children: page, priority: 1_000_000 });
  h.host();
  h.conversation(false);
  h.conversation(true);
  assert.equal(h.back(), true);
  assert.deepEqual(h.navigated, [
    conversationRoutes.buildConversationHref("parent"),
  ]);
  h.overlay("call", {
    children: page,
    priority: 1_000_000,
    modal: true,
    onRequestClose: () => minimized++,
  });
  h.host();
  h.conversation(false);
  h.conversation(true);
  h.back();
  assert.equal(minimized, 2);
  assert.equal(h.navigated.length, 1);
  h.unmount("call");
  h.host();
  h.conversation(false);
  h.conversation(true);
  h.back();
  assert.equal(h.navigated.length, 2);
  h.unmount("conversation");
  h.unmount("host");
});

test("a modal without a dismiss action never forwards Back to hidden overlays", () => {
  const h = harness();
  h.host();
  let closed = false;
  h.overlay("menu", {
    children: "Menu",
    onRequestClose: () => {
      closed = true;
    },
  });
  h.overlay("modal", { children: "Busy", priority: 10, modal: true });
  h.host();
  assert.equal(h.back(), true);
  assert.equal(closed, false);
  h.unmount("modal");
  h.host();
  assert.equal(h.back(), true);
  assert.equal(closed, true);
  h.unmount("host");
});

test("minimize, restore and close preserve mounted call content and restore lower layers", () => {
  const h = harness();
  h.host();
  h.overlay("menu", { children: "Menu", priority: 100_000 });
  const page = { type: "MeetingPage" };
  h.overlay("call", { children: page, priority: 1_000_000, modal: true });
  const original = h.host().layers.at(-1)!;
  h.overlay("call", { children: page, priority: 1_000_000, modal: false });
  const minimized = h.host();
  assert.equal(nativeModalPresentation.getSnapshot(), false);
  assert.equal(minimized.layers.at(-1)!.key, original.key);
  assert.equal(minimized.layers.at(-1)!.props.children, page);
  assert.equal(minimized.background.props.pointerEvents, "auto");
  assert.equal(minimized.background.props.accessibilityElementsHidden, false);
  assert.equal(minimized.layers[0].props.pointerEvents, "box-none");
  h.overlay("call", { children: page, priority: 1_000_000, modal: true });
  const restored = h.host();
  assert.equal(nativeModalPresentation.getSnapshot(), true);
  assert.equal(restored.layers.at(-1)!.key, original.key);
  assert.equal(restored.layers.at(-1)!.props.children, page);
  assert.equal(restored.layers[0].props.pointerEvents, "none");
  h.unmount("call");
  const closed = h.host();
  assert.equal(closed.layers.length, 1);
  assert.equal(closed.layers[0].props.children, "Menu");
  assert.equal(closed.background.props.accessibilityElementsHidden, false);
  assert.equal(closed.layers[0].props.accessibilityElementsHidden, false);
});
