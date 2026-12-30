import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { nativeModalPresentation } from "../src/xgui/components/xgui-native-modal-state.ts";

function renderers() {
  const modules = new Map<string, any>();
  const load = (name: string) => {
    if (modules.has(name)) return modules.get(name);
    const source = readFileSync(
      new URL("../src/xgui/components/" + name + ".tsx", import.meta.url),
      "utf8",
    );
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const exports: any = {};
    const jsx = (type: any, props: any) => ({ type, props });
    const gesture = (): any => new Proxy({}, { get: () => () => gesture() });
    runInNewContext(
      code +
        (name === "xgui-toast" ? "\nexports.ToastView=XGUIToastView;" : ""),
      {
        exports,
        require(path: string): any {
          if (path === "./xgui-native-modal") return load("xgui-native-modal");
          if (path === "./xgui-native-modal-state")
            return { nativeModalPresentation };
          if (path === "react")
            return {
              createContext: () => ({}),
              useState: (value: any) => [value, () => {}],
              useEffect() {},
              useSyncExternalStore: (_: any, get: () => any) => get(),
            };
          if (path === "react/jsx-runtime") return { jsx, jsxs: jsx };
          if (path === "react-native")
            return {
              Modal: "NativeModal",
              View: "View",
              Pressable: "Pressable",
              StyleSheet: { absoluteFill: {}, create: (value: any) => value },
            };
          if (path === "react-native-safe-area-context")
            return {
              useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
              useSafeAreaFrame: () => ({ x: 0, y: 0, width: 400, height: 800 }),
            };
          if (path === "react-native-gesture-handler")
            return {
              Gesture: {
                Pinch: gesture,
                Pan: gesture,
                Tap: gesture,
                Simultaneous: gesture,
                Exclusive: gesture,
              },
              GestureDetector: "GestureDetector",
              GestureHandlerRootView: "GestureRoot",
            };
          if (path === "react-native-reanimated")
            return {
              __esModule: true,
              default: { View: "AnimatedView" },
              useSharedValue: (value: any) => ({ value }),
              useAnimatedStyle: (fn: any) => fn(),
            };
          if (path === "@/xgui/theme/use-xgui-theme")
            return { useXGUITheme: () => ({ colors: {} }) };
          if (path === "@/xgui/components/xgui-preview-bar") return { XGUIPreviewBar: "PreviewBar" };
          if (path === "@/components/mi-sans-text") return { Text: "Text" };
          if (
            path === "@/components/icons/integration-icons" ||
            path === "react-native-svg" ||
            path === "expo-file-system" ||
            path === "@/xgui/components/xgui-loading-icon"
          )
            return {};
          throw new Error(path);
        },
      },
    );
    modules.set(name, exports);
    return exports;
  };
  const native = (element: any) => {
    assert.equal(
      typeof element.type,
      "function",
      "XGUI component must use the coordinated native modal",
    );
    return element.type(element.props);
  };
  return {
    gallery(props: any) {
      return native(load("xgui-gallery").XGUIGallery(props));
    },
    dialog(props: any) {
      return native(load("xgui-dialog").XGUIDialog(props));
    },
    toast(props: any) {
      return native(load("xgui-toast").ToastView(props));
    },
  };
}

test("gallery, dialog and loading toast yield native windows to a call without closing their owners", () => {
  const h = renderers();
  let galleryCloses = 0,
    dialogCloses = 0,
    toastCloses = 0;
  const image = { uri: "file:///saved-preview.png" };
  const gallery = {
    accessibilityLabel: "图片",
    source: image,
    open: true,
    onOpenChange: () => galleryCloses++,
    onSave() {},
  };
  const dialog = {
    title: "确认",
    open: true,
    dismissible: true,
    actions: [],
    onOpenChange: () => dialogCloses++,
  };
  const toast = {
    toast: { type: "loading", modal: true, message: "等待操作" },
    onDismiss: () => toastCloses++,
  };
  const render = () => [h.gallery(gallery), h.dialog(dialog), h.toast(toast)];
  assert.ok(
    render().every((node) => node.type === "NativeModal" && node.props.visible),
  );
  const release = nativeModalPresentation.suspend();
  try {
    assert.ok(
      render().every(
        (node) => !node.props.visible && node.props.animationType === "none",
      ),
    );
    assert.equal(h.dialog({ ...dialog, title: "新提示" }).props.visible, false);
    assert.deepEqual([galleryCloses, dialogCloses, toastCloses], [0, 0, 0]);
    assert.equal(gallery.open, true);
    assert.equal(gallery.source, image);
    assert.equal(dialog.open, true);
  } finally {
    release();
  }
  const restored = render();
  assert.ok(restored.every((node) => node.props.visible));
  assert.equal(restored[1].props.animationType, "fade");
  restored[1].props.onRequestClose();
  assert.equal(
    dialogCloses,
    1,
    "normal native Back works again after the call minimizes",
  );
  assert.equal(h.dialog({ ...dialog, open: false }).props.visible, false);
});

test("nested presentation owners release independently and notify only on visibility transitions", () => {
  const transitions: boolean[] = [];
  const unsubscribe = nativeModalPresentation.subscribe(() =>
    transitions.push(nativeModalPresentation.getSnapshot()),
  );
  const first = nativeModalPresentation.suspend(),
    second = nativeModalPresentation.suspend();
  first();
  first();
  assert.equal(nativeModalPresentation.getSnapshot(), true);
  second();
  second();
  unsubscribe();
  assert.deepEqual(transitions, [true, false]);
});
