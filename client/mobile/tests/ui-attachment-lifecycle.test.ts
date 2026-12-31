import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { ClientMessage } from "../src/core/models.ts";
import * as presenter from "../src/domain/messages/message-presenter.ts";
import { createAttachmentScope } from "../src/features/conversation/attachments/attachment-scope.ts";
import { createImageWindow } from "../src/features/conversation/messages/image-window.ts";
import { createMessageListBuilder } from "../src/features/conversation/messages/message-list-items.ts";
import { buildImagePreviewGallery } from "../src/features/image-preview/image-preview-gallery.ts";
import { presentChatRecordMessages } from "../src/features/chat-records/chat-record-model.ts";

type Element = { type: any; props: any };
type Slot = {
  value?: any;
  deps?: unknown[];
  cleanup?: () => void;
  set?: (value: any) => void;
};
const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";
const icon = "33333333-3333-4333-8333-333333333333";
const card = (): ClientMessage =>
  ({
    id: "ui",
    seq: 2,
    body: {
      type: "ui",
      version: 1,
      blocks: [
        {
          type: "row",
          items: [
            {
              type: "image",
              file_id: first,
              width: 100,
              height: 100,
              alt: "第一张",
            },
            {
              type: "image",
              file_id: second,
              width: 100,
              height: 100,
              alt: "第二张",
            },
          ],
        },
        {
          type: "link",
          title: "入口",
          url: "https://example.com",
          icon_file_id: icon,
        },
      ],
    },
  }) as ClientMessage;
const image = (id: string, seq: number): ClientMessage =>
  ({ id, seq, body: { type: "image", fileId: id } }) as ClientMessage;
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture(platform: string) {
  const slots = new Map<string, Slot[]>();
  let owner = "",
    cursor = 0,
    pending: (() => void)[] = [];
  const acquired: string[] = [],
    released: string[] = [];
  const listeners = new Set<(event: any) => void>();
  const appListeners = new Set<(state: string) => void>();
  const environment = { focused: true, appState: "active" };
  const input = {
    messages: [card()],
    visible: new Set<string>(),
    focused: true,
  };
  function slot() {
    const values = slots.get(owner) ?? [];
    slots.set(owner, values);
    return (values[cursor++] ??= {});
  }
  const changed = (
    before: unknown[] | undefined,
    next: unknown[] | undefined,
  ) =>
    !before ||
    !next ||
    before.length !== next.length ||
    next.some((value, i) => !Object.is(value, before[i]));
  const react = {
    createContext: (value: any) => {
      const ctx = { value, Provider: {} as any };
      ctx.Provider = { ctx };
      return ctx;
    },
    useContext: (ctx: any) => ctx.value,
    useCallback: (fn: any, deps: unknown[]) => react.useMemo(() => fn, deps),
    useRef(initial: any) {
      const value = slot();
      return (value.value ??= { current: initial });
    },
    useState(initial: any) {
      const value = slot();
      if (!("value" in value))
        value.value = typeof initial === "function" ? initial() : initial;
      value.set ??= (next: any) => {
        value.value = typeof next === "function" ? next(value.value) : next;
      };
      return [value.value, value.set];
    },
    useMemo(fn: () => any, deps: unknown[]) {
      const value = slot();
      if (changed(value.deps, deps)) {
        value.value = fn();
        value.deps = deps;
      }
      return value.value;
    },
    useEffect(fn: () => any, deps?: unknown[]) {
      const value = slot();
      if (changed(value.deps, deps))
        pending.push(() => {
          value.cleanup?.();
          value.deps = deps;
          value.cleanup = fn();
        });
    },
    useLayoutEffect(fn: () => any, deps?: unknown[]) {
      react.useEffect(fn, deps);
    },
  };
  function render(name: string, fn: (...args: any[]) => any, ...args: any[]) {
    owner = name;
    cursor = 0;
    pending = [];
    const result = fn(...args);
    pending.forEach((run) => run());
    return result;
  }
  function dispose(name?: string) {
    for (const [key, values] of slots)
      if (!name || key === name) {
        values.forEach((value) => value.cleanup?.());
        slots.delete(key);
      }
  }
  const client = {
    subscribe(fn: (event: any) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    attachments: {
      async acquire(fileId: string) {
        acquired.push(fileId);
        return {
          fileId,
          localUri: "file:///fixture/" + fileId,
          sizeBytes: 1,
          async release() {
            released.push(fileId);
          },
        };
      },
    },
  };
  const jsx = (type: any, props: any): Element => ({ type, props });
  const modules: Record<string, any> = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": {
      Platform: { OS: platform },
      Keyboard: { dismiss() {} },
      AppState: {
        get currentState() {
          return environment.appState;
        },
        addEventListener: (
          _name: string,
          listener: (state: string) => void,
        ) => {
          appListeners.add(listener);
          return {
            remove() {
              appListeners.delete(listener);
            },
          };
        },
      },
      View: "View",
      FlatList: "FlatList",
      Modal: "Modal",
      StyleSheet: { create: (value: any) => value },
    },
    "expo-file-system/legacy": {},
    "expo-router": { useIsFocused: () => environment.focused },
    "@/domain/messages/message-presenter": presenter,
    "@/data/resources/resource-file-extension": {},
    "@/data/resources/resource-opener": {},
    "./attachment-scope": { createAttachmentScope },
    "@/features/image-preview/image-preview-gallery": {
      buildImagePreviewGallery,
    },
    "@/features/image-preview/image-preview-view": {
      ImagePreviewView: "ImagePreviewView",
    },
    "@/features/video-preview/video-preview-view": {
      VideoPreviewView: "VideoPreviewView",
    },
    "@/data/resources/resource-media-library": {},
    "@/navigation/session-page": { LivePage: "LivePage" },
    "@/xgui": {
      useXGUITheme: () => ({ colors: {} }),
      useXGUIToast: () => ({ show() {} }),
    },
    "@/components/mi-sans-text": { Text: "Text" },
    "@/components/icons/app-icon": { AppIcon: "AppIcon" },
    "@/components/icons/icon-metrics": { iconSizes: {} },
    "@/diagnostics/mobile-perf": {
      measureMobilePerf: (_key: string, fn: () => any) => fn(),
      recordMobilePerf() {},
    },
    "@/components/feedback/content-state": { ContentState: "ContentState" },
    "@/components/navigation/app-header": { AppHeader: "AppHeader" },
    "react-native-safe-area-context": {
      useSafeAreaInsets: () => ({ bottom: 0 }),
    },
    "@/xgui/components/xgui-overlay-host": { XGUIOverlayHost: "OverlayHost" },
    "@/features/conversation/messages/use-read-only-actions": {
      useReadOnlyActions: () => ({
        openEntity() {},
        onLongPress() {},
        dialogs: null,
      }),
    },
    "@/features/conversation/stickers/sticker-message": {
      StickerViewport: "StickerViewport",
    },
    "@/features/chat-records/chat-record-model": { presentChatRecordMessages },
    "@/adapters/sdk/target": {
      sdkAvatarServer: () => ({ id: "server", url: "https://example.com" }),
    },
    "@/components/forms/app-button": {},
    "@/components/avatar/avatar-source": {
      ChatAvatarViewport: { Provider: "AvatarProvider" },
    },
    "@/components/avatar/avatar-viewport": {
      createAvatarViewport: () => ({ update() {}, setActive() {} }),
    },
    "@/features/conversation/messages/message-bubble": {
      MessageBubble: "MessageBubble",
    },
    "./message-list-items": { createMessageListBuilder },
    "./image-window": { createImageWindow },
    "./use-message-history-pagination": {
      useMessageHistoryPagination: () => ({ updateMetrics() {} }),
    },
  };
  function load(file: string) {
    const source = readFileSync(
      new URL("../src/features/" + file, import.meta.url),
      "utf8",
    );
    const output = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const exports: Record<string, any> = {};
    runInNewContext(output, {
      exports,
      AbortController,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      require(id: string) {
        if (id in modules) return modules[id];
        if (id.startsWith("@hugeicons/core-free-icons/")) return {};
        throw Error("Missing dependency: " + id);
      },
    });
    return exports;
  }
  const attachments = load("conversation/attachments/use-attachments.ts");
  modules["./use-attachments"] = attachments;
  modules["@/features/conversation/attachments/use-attachments"] = attachments;
  const preview = load("conversation/attachments/attachment-preview.tsx");
  modules["@/features/conversation/attachments/attachment-preview"] = preview;
  const recordView = load("chat-records/chat-record-view.tsx");
  modules["@/features/chat-records/chat-record-view"] = recordView;
  const records = load("chat-records/use-sdk-record.tsx");
  const list = load("conversation/messages/message-list.tsx");
  const media = () =>
    render(
      "media",
      attachments.useSDKAttachments,
      client,
      input.messages,
      input.visible,
      input.focused,
    );
  const find = (node: any, type: any): Element | undefined => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const result = find(child, type);
        if (result) return result;
      }
      return;
    }
    if (!node || typeof node !== "object") return;
    if (node.type?.ctx) node.type.ctx.value = node.props.value;
    return node.type === type ? node : find(node.props?.children, type);
  };
  const present = () =>
    input.messages.map((message) => ({
      ...message,
      author: "应用",
      avatar: "",
      role: "other",
      reactions: [],
      createdAt: "2026-01-01T00:00:00Z",
    }));
  function messageList() {
    const current = media();
    const tree = render("list", list.MessageList, {
      messages: present(),
      optimisticMessages: [],
      compactRenderWindow: true,
      conversationId: "room",
      currentUserId: "me",
      server: { id: "server", url: "https://example.com" },
      resourceStates: current.states,
      onImageWindowChange: current.onImageWindowChange,
    });
    return find(tree, "FlatList")!;
  }
  function previewView() {
    const modal = preview.AttachmentPreview({ media: media() });
    if (!modal) {
      dispose("preview");
      return null;
    }
    const child = modal.props.children;
    return render("preview", child.type, child.props);
  }
  const recordInput = { body: null as any, routed: false };
  const session = { client, account: { userId: "me" } };
  const recordHook = () =>
    render(
      "recordHook",
      records.useSDKRecord,
      session,
      {
        messages: [{ id: "forward", body: recordInput.body }],
        resolveMentionLabel: () => undefined,
      },
      () => {},
      recordInput.routed,
    );
  function readRecord(tree: any, name: string) {
    const view = find(tree, recordView.ChatRecordView)!;
    const content = render(name + "View", view.type, view.props);
    return { tree, view, flat: find(content, "FlatList")! };
  }
  function recordScreen() {
    const state = recordHook();
    if (!state.viewer) {
      dispose("record");
      dispose("recordView");
      return null;
    }
    const tree = render("record", state.viewer.type, state.viewer.props);
    const nested = find(tree, state.viewer.type);
    if (!nested) {
      dispose("nestedRecord");
      dispose("nestedRecordView");
    }
    return { ...readRecord(tree, "record"), nested };
  }
  return {
    input,
    environment,
    acquired,
    released,
    media,
    messageList,
    previewView,
    find,
    cell: (fn: any, props: any) => render("cell", fn, props),
    dispose,
    openRecord(body: any, routed = false) {
      recordInput.body = body;
      recordInput.routed = routed;
      recordHook().onOpen("forward");
      return recordScreen()!;
    },
    recordScreen,
    nestedRecord(element: any) {
      return readRecord(
        render("nestedRecord", element.type, element.props),
        "nestedRecord",
      );
    },
    recordPreview(tree: any) {
      return find(tree, preview.AttachmentPreview);
    },
    setAppState(state: string) {
      environment.appState = state;
      for (const listener of appListeners) listener(state);
    },
    expire(fileId: string) {
      for (const listener of listeners)
        listener({
          name: "attachment.changed",
          data: { fileId, status: "expired" },
        });
    },
  };
}

for (const platform of ["android", "ios"]) {
  for (const routed of [false, true])
    test(`${platform}: forwarded UI assets load through SDKRecord visibility and retain read-only previews: routed=${routed}`, async (t) => {
      const f = fixture(platform);
      t.after(() => f.dispose());
      // Routed records are rendered in their child page while the source route loses focus.
      f.environment.focused = !routed;
      const body = {
        type: "forward_bundle",
        itemCount: 1,
        items: [
          {
            senderName: "应用",
            senderType: "app",
            sentAt: "2026-01-01T00:00:00Z",
            summary: "转发 UI",
            body: card().body,
          },
        ],
      };
      let screen = f.openRecord(body, routed);
      assert.equal(
        f.acquired.length,
        0,
        "offscreen record items must not download",
      );
      const item = screen.flat.props.data[0];
      screen.flat.props.onViewableItemsChanged({
        viewableItems: [{ item, isViewable: true }],
        changed: [{ item, isViewable: true }],
      });
      f.recordScreen();
      await tick();
      screen = f.recordScreen()!;
      assert.deepEqual(f.acquired, [first, second, icon]);
      const bubble = screen.flat.props.renderItem({ item });
      assert.equal(
        bubble.props.resourceStates.get(first)?.resource?.uri,
        "file:///fixture/" + first,
      );
      assert.equal(bubble.props.resourceStates.get(icon)?.status, "ready");
      assert.equal(bubble.props.canRespondToChoice, false);
      assert.equal(bubble.props.canAddReaction, false);
      await bubble.props.onImagePress(first, item.message.id);
      let preview = f.recordPreview(f.recordScreen()!.tree)!;
      assert.equal(preview.props.media.preview.fileId, first);
      assert.equal(preview.props.media.messages[0].id, item.message.id);
      assert.equal(
        buildImagePreviewGallery(preview.props.media.messages).length,
        2,
        "icons must not join the forwarded gallery",
      );
      preview.props.media.selectImage({
        messageId: item.message.id,
        fileId: second,
      });
      preview = f.recordPreview(f.recordScreen()!.tree)!;
      assert.equal(preview.props.media.preview.fileId, second);
      preview.props.media.closePreview();
      f.setAppState("background");
      f.recordScreen();
      await tick();
      assert.equal(f.released.length, 3);
      f.setAppState("active");
      f.recordScreen();
      await tick();
      assert.equal(f.acquired.length, 6);
      screen = f.recordScreen()!;
      screen.flat.props.onViewableItemsChanged({
        viewableItems: [],
        changed: [{ item, isViewable: false }],
      });
      f.recordScreen();
      await tick();
      assert.equal(f.released.length, 6);
      screen = f.recordScreen()!;
      screen.flat.props.onViewableItemsChanged({
        viewableItems: [{ item, isViewable: true }],
        changed: [{ item, isViewable: true }],
      });
      f.recordScreen();
      await tick();
      screen = f.recordScreen()!;
      assert.equal(f.acquired.length, 9);
      screen.view.props.goBack();
      assert.equal(f.recordScreen(), null);
      await tick();
      assert.equal(f.released.length, 9);
    });

  test(`${platform}: nested forwarded UI records own their attachment leases`, async (t) => {
    const f = fixture(platform);
    t.after(() => f.dispose());
    const entry = (body: any) => ({
      senderName: "应用",
      senderType: "app",
      sentAt: "",
      summary: "记录",
      body,
    });
    const nestedBody = {
      type: "forward_bundle",
      itemCount: 1,
      items: [entry(card().body)],
    };
    let screen = f.openRecord({
      type: "forward_bundle",
      itemCount: 2,
      items: [entry(card().body), entry(nestedBody)],
    });
    const item = screen.flat.props.data[0];
    screen.flat.props.onViewableItemsChanged({
      viewableItems: [{ item }],
      changed: [{ item }],
    });
    f.recordScreen();
    await tick();
    screen = f.recordScreen()!;
    assert.equal(f.acquired.length, 3);
    screen.view.props.onOpenRecord(screen.flat.props.data[1].message.id);
    screen = f.recordScreen()!;
    await tick();
    assert.equal(
      f.released.length,
      3,
      "the hidden parent record must release its assets",
    );
    let nested = f.nestedRecord(screen.nested);
    const child = nested.flat.props.data[0];
    nested.flat.props.onViewableItemsChanged({
      viewableItems: [{ item: child }],
      changed: [{ item: child }],
    });
    nested = f.nestedRecord(screen.nested);
    await tick();
    assert.equal(f.acquired.length, 6);
    nested.view.props.goBack();
    f.recordScreen();
    await tick();
    assert.equal(
      f.released.length,
      6,
      "closing the nested record must release only its own leases",
    );
    assert.equal(
      f.acquired.length,
      9,
      "the visible parent can reacquire its assets",
    );
  });

  test(`${platform}: visible UI assets acquire once and release on focus loss or revocation`, async (t) => {
    const f = fixture(platform);
    t.after(() => f.dispose());
    f.input.visible = new Set(["ui"]);
    f.media();
    await tick();
    const current = f.media();
    assert.deepEqual(f.acquired, [first, second, icon]);
    for (const id of [first, second, icon])
      assert.equal(
        current.states.get(id)?.resource?.uri,
        "file:///fixture/" + id,
      );
    f.media();
    await tick();
    assert.equal(f.acquired.length, 3);
    f.input.focused = false;
    f.media();
    await tick();
    assert.equal(f.released.length, 3);
    f.input.focused = true;
    f.media();
    await tick();
    assert.equal(f.acquired.length, 6);
    f.input.messages = [{ ...card(), body: { type: "revoked" } }];
    f.media();
    await tick();
    assert.equal(f.released.length, 6);
    assert.equal(f.media().states.size, 0);
  });

  test(`${platform}: compact list preloads every UI asset by cell bounds and delivers resource states`, async (t) => {
    const f = fixture(platform);
    t.after(() => f.dispose());
    const flat = f.messageList();
    const item = flat.props.data.find((entry: any) => entry.type === "message");
    let measured = 0;
    const cell = f.cell(flat.props.CellRendererComponent, {
      item,
      onLayout() {
        measured++;
      },
    });
    cell.props.onLayout({ nativeEvent: { layout: { y: 0, height: 100 } } });
    flat.props.onLayout({ nativeEvent: { layout: { height: 300 } } });
    assert.equal(measured, 1);
    f.media();
    await tick();
    assert.deepEqual(f.acquired, [first, second, icon]);
    const next = f.messageList(),
      bubble = next.props.renderItem({ item });
    assert.equal(bubble.props.resourceStates.size, 3);
    assert.equal(bubble.props.resourceStates.get(first)?.status, "ready");
    next.props.onScroll({
      nativeEvent: {
        layoutMeasurement: { height: 300 },
        contentOffset: { y: 1000 },
        contentSize: { height: 2000 },
      },
    });
    f.media();
    await tick();
    assert.equal(f.released.length, 3);
    f.dispose("cell");
    f.media();
    assert.equal(f.media().states.size, 0);
  });

  test(`${platform}: previews open UI images, swipe across all images, and reject icons or removed membership`, async (t) => {
    const f = fixture(platform);
    t.after(() => f.dispose());
    f.input.messages = [image("old", 1), card(), image("new", 3)];
    await f.media().open("old", "old");
    let view = f.previewView();
    assert.equal(view?.type, "ImagePreviewView");
    view!.props.onSwipeLeft();
    assert.equal(f.media().preview?.fileId, first);
    view = f.previewView();
    assert.ok(view);
    view.props.onSwipeLeft();
    assert.equal(f.media().preview?.fileId, second);
    f.input.messages = [card(), image("new", 3)];
    view = f.previewView();
    assert.ok(
      view,
      "removing the initially opened image must retain the current UI image",
    );
    view.props.onSwipeLeft();
    assert.equal(f.media().preview?.fileId, "new");
    f.media().closePreview();
    f.previewView();
    await f.media().open(second, "ui");
    assert.equal(f.previewView()?.type, "ImagePreviewView");
    await f.media().open(icon, "ui");
    assert.equal(f.media().preview, undefined);
    await f.media().open(first, "new");
    assert.equal(f.media().preview, undefined);
    await f.media().open(second, "ui");
    f.input.messages = [
      {
        ...card(),
        body: {
          type: "ui",
          version: 1,
          blocks: [
            {
              type: "image",
              file_id: first,
              width: 100,
              height: 100,
              alt: "仅第一张",
            },
          ],
        },
      },
    ];
    assert.equal(f.media().preview, undefined);
    assert.equal(f.previewView(), null);
    await tick();
    assert.ok(f.released.length > 0);
  });
}
