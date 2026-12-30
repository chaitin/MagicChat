import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import {
  buildSendTargetHref,
  parseSendTargetRequest,
  sendTargetScope,
  toggleSendTarget,
} from "../src/navigation/send-target.ts";
import { nativeModalPresentation } from "../src/xgui/components/xgui-native-modal-state.ts";

const source = (file: string) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const session = {
  id: "server",
  url: "https://example.test",
  userId: "user",
  accessToken: "not-for-route",
};
const entity = {
  type: "user" as const,
  id: "550e8400-e29b-41d4-a716-446655440000",
};
const forwardRequest = {
  purpose: "forward" as const,
  sourceConversationId: "source-id",
  messageId: "message-id",
};
const namecardRequest = { purpose: "namecard" as const, entity };

test("转发和名片的路由仅传实体/消息引用与账号作用域，不携带消息预览或凭据", () => {
  for (const request of [forwardRequest, namecardRequest]) {
    const href = buildSendTargetHref(session, 3, request);
    assert.equal(href.pathname, "/send-to");
    assert.deepEqual(
      parseSendTargetRequest(href.params, sendTargetScope(session, 3)),
      request,
    );
    assert.doesNotMatch(
      JSON.stringify(href),
      /accessToken|not-for-route|author|summary|createdAt/,
    );
    for (const target of [
      { ...session, id: "other" },
      { ...session, url: "https://other.test" },
      { ...session, userId: "other" },
    ]) {
      assert.equal(
        parseSendTargetRequest(href.params, sendTargetScope(target, 3)),
        null,
      );
    }
    assert.equal(
      parseSendTargetRequest(href.params, sendTargetScope(session, 4)),
      null,
    );
  }
});

test("无效或重复的路由参数不能形成可发送请求", () => {
  const scope = sendTargetScope(session, 3);
  const params = buildSendTargetHref(session, 3, forwardRequest).params;
  for (const override of [
    { scope: [scope] },
    { purpose: "other" },
    { messageId: ["message-id"] },
    { messageId: "" },
    { sourceConversationId: "../source" },
  ]) {
    assert.equal(
      parseSendTargetRequest({ ...params, ...override }, scope),
      null,
    );
  }
  const card = buildSendTargetHref(session, 3, namecardRequest).params;
  assert.equal(
    parseSendTargetRequest({ ...card, entityType: "topic" }, scope),
    null,
  );
  assert.equal(
    parseSendTargetRequest({ ...card, entityId: "invalid" }, scope),
    null,
  );
});

test("转发支持多选与取消，名片单选替换；选择更新不修改原集合", () => {
  const original = new Set(["a"]);
  assert.deepEqual([...toggleSendTarget(original, "b", "forward")], ["a", "b"]);
  assert.deepEqual([...toggleSendTarget(original, "a", "forward")], []);
  assert.deepEqual([...toggleSendTarget(original, "b", "namecard")], ["b"]);
  assert.deepEqual([...toggleSendTarget(original, "a", "namecard")], []);
  assert.deepEqual([...original], ["a"]);
});

type Element = { type: string; props: Record<string, any>; children: any[] };
function compileFunction(file: string, name: string) {
  const code = source(file);
  const ast = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const fn = ast.statements.find(
    (item) => ts.isFunctionDeclaration(item) && item.name?.text === name,
  )!;
  return ts.transpileModule(
    `export ${fn.getText(ast).replace(/^export /, "")}`,
    {
      fileName: "test.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
      },
    },
  ).outputText;
}
const React = {
  createElement: (
    type: string,
    props: Record<string, any>,
    ...children: any[]
  ): Element => ({ type, props, children }),
};
function find(node: Element, type: string): Element {
  if (node.type === type) return node;
  for (const child of node.children.flat()) {
    if (child && typeof child === "object") {
      const result = find(child, type);
      if (result) return result;
    }
  }
  return undefined as unknown as Element;
}

test("独立页header为返回/标题/发送，下方搜索列表，无预览、无类型文字；搜索保留已选会话", () => {
  for (const request of [forwardRequest, namecardRequest]) {
    const states: any[] = ["", new Set<string>()];
    let cursor = 0;
    const sent: string[][] = [];
    let backCount = 0;
    let submitting = false;
    const exports: any = {};
    runInNewContext(
      compileFunction("features/send-to/send-to-view.tsx", "SendToView"),
      {
        exports,
        React,
        Set,
        View: "View",
        FlatList: "FlatList",
        KeyboardAwareScreen: "KeyboardAwareScreen",
        AppHeader: "AppHeader",
        HalfScreenSearchInput: "Search",
        HalfScreenSelectionRow: "Row",
        ConversationAvatar: "Avatar",
        ContentState: "Empty",
        XGUIButton: "Button",
        Stack: { Screen: "StackScreen" },
        Keyboard: { dismiss() {} },
        useXGUITheme: () => ({
          colors: { background0: "header-bg", background2: "list-bg" },
        }),
        useState: () => {
          const index = cursor++;
          return [
            states[index],
            (value: any) => {
              states[index] =
                typeof value === "function" ? value(states[index]) : value;
            },
          ];
        },
        useMemo: (fn: Function) => fn(),
        useCallback: (fn: Function) => fn,
        orderConversations: (items: unknown[]) => items,
        toggleSendTarget,
      },
    );
    const render = () => {
      cursor = 0;
      return exports.SendToView({
        request,
        session,
        routed: true,
        submitting,
        send: (ids: string[]) => sent.push(ids),
        onBack: () => {
          backCount++;
        },
        conversations: [
          { id: "a", name: "Alice", type: "direct" },
          { id: "b", name: "Bob", type: "group" },
          { id: "no-send", name: "Disabled", canSend: false },
          { id: "archived", name: "Archived", topic: { archived: true } },
        ],
      }) as Element;
    };
    let tree = render();
    let header = find(tree, "AppHeader");
    assert.equal(
      header.props.title,
      request.purpose === "namecard" ? "发送名片" : "转发消息",
    );
    assert.equal(header.props.headerAction.props.disabled, true);
    assert.equal(find(tree, "StackScreen").props.options.gestureEnabled, true);
    header.props.onBackPress();
    assert.equal(backCount, 1);
    let list = find(tree, "FlatList");
    assert.deepEqual(
      Array.from(list.props.data, (item: any) => item.id),
      ["a", "b"],
    );
    const row = list.props.renderItem({ item: list.props.data[0] }) as Element;
    assert.equal(row.props.checkboxPosition, "end");
    assert.equal(row.props.value, undefined);
    assert.equal(row.props.leading.type, "Avatar");
    assert.equal(row.props.leading.props.size, 32);
    assert.equal(find(tree, "View").props.style.backgroundColor, "header-bg");
    assert.equal(tree.props.contentBackground, "list-bg");
    row.props.onPress();
    assert.equal(sent.length, 0);
    tree = render();
    header = find(tree, "AppHeader");
    assert.equal(header.props.headerAction.props.disabled, false);
    assert.equal(header.props.headerAction.children[0], "发送(1)");
    find(tree, "Search").props.onChangeText("  BOB  ");
    tree = render();
    list = find(tree, "FlatList");
    assert.deepEqual(
      Array.from(list.props.data, (item: any) => item.id),
      ["b"],
    );
    find(tree, "AppHeader").props.headerAction.props.onPress();
    assert.deepEqual(Array.from(sent[0]), ["a"]);
    assert.doesNotMatch(
      JSON.stringify(tree),
      /sourcePreview|sourceAuthor|sourceSummary|HalfScreenDialog/,
    );
    submitting = true;
    tree = render();
    header = find(tree, "AppHeader");
    assert.equal(header.props.headerAction.props.loading, true);
    assert.equal(header.props.headerAction.props.disabled, true);
    assert.equal(find(tree, "StackScreen").props.options.gestureEnabled, false);
    assert.match(
      source("features/send-to/sdk-send-picker.tsx"),
      /hardwareBackPress[\s\S]*?busy\.current \|\| !!retry/,
    );
    header.props.onBackPress();
    assert.equal(backCount, 1);
    list = find(tree, "FlatList");
    list.props.renderItem({ item: list.props.data[0] }).props.onPress();
    assert.deepEqual([...states[1]], ["a"]);
  }
});

test("发送列表可缩小头像，其他页面默认与compact头像尺寸保持不变", () => {
  const exports: any = {};
  runInNewContext(
    compileFunction(
      "features/messages/conversation-avatar.tsx",
      "ConversationAvatar",
    ),
    {
      exports,
      React,
      View: "View",
      BaseConversationAvatar: "BaseAvatar",
      XGUIBadge: "Badge",
      styles: {},
      useTopicSender: () => undefined,
      useXGUITheme: () => ({ colors: {} }),
      getConversationAvatarName: () => "Alice",
      getConversationAvatarType: () => "user",
    },
  );
  for (const [options, containerSize, avatarSize] of [
    [{}, 44, 44],
    [{ compact: true }, 28, 24],
    [{ size: 36 }, 36, 36],
  ] as const) {
    const tree: Element = exports.ConversationAvatar({
      conversation: { type: "direct", unreadCount: 0 },
      server: session,
      ...options,
    });
    assert.equal(tree.props.style.width, containerSize);
    assert.equal(tree.props.style.height, containerSize);
    assert.equal(find(tree, "BaseAvatar").props.size, avatarSize);
  }
  const base: any = {};
  runInNewContext(
    compileFunction(
      "features/messages/conversation-avatar.tsx",
      "BaseConversationAvatar",
    ),
    {
      exports: base,
      React,
      AppAvatar: "AppAvatar",
    },
  );
  assert.equal(
    base.BaseConversationAvatar({
      avatarName: "Alice",
      avatarType: "user",
      size: 36,
      conversation: {},
      server: session,
    }).props.size,
    36,
  );
});

test("公共选择行保留默认左侧选择框，右侧选择框使用20尺寸和fg-3边框", () => {
  const exports: any = {};
  const controls = source(
    "features/conversation/half-screen-selection-controls.tsx",
  );
  const styleExports: any = {};
  runInNewContext(
    `${controls.slice(controls.indexOf("const styles ="))}\nexports.styles = styles`,
    {
      exports: styleExports,
      StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    },
  );
  runInNewContext(
    compileFunction(
      "features/conversation/half-screen-selection-controls.tsx",
      "HalfScreenSelectionRow",
    ),
    {
      exports,
      React,
      View: "View",
      Pressable: "Pressable",
      Text: "Text",
      CheckIcon: "Check",
      AppIcon: "AppIcon",
      styles: styleExports.styles,
      useXGUITheme: () => ({ colors: { foreground3: "fg-3", brand: "brand" } }),
      Boolean,
    },
  );
  for (const position of ["start", "end"]) {
    const row: Element = exports.HalfScreenSelectionRow({
      checkbox: true,
      checkboxPosition: position,
      title: "Alice",
      leading: "avatar",
      selected: true,
    });
    assert.equal(row.props.accessibilityState.checked, true);
    const content: Element = row.children[0]({ pressed: false });
    const children = content.children.filter(Boolean);
    const checkIndex = children.findIndex(
      (item: Element) => find(item, "AppIcon")?.props.icon === "Check",
    );
    const textIndex = children.findIndex(
      (item: Element) => item.type === "Text",
    );
    assert.ok(
      position === "end" ? checkIndex > textIndex : checkIndex < textIndex,
    );
    assert.equal(
      Object.assign({}, ...children[checkIndex].props.style).backgroundColor,
      "brand",
    );
    const unchecked: Element = exports.HalfScreenSelectionRow({
      checkbox: true,
      checkboxPosition: position,
      title: "Alice",
      selected: false,
    });
    const uncheckedContent: Element = unchecked.children[0]({ pressed: false });
    const checkbox =
      uncheckedContent.children.filter(Boolean)[position === "start" ? 0 : 1];
    const style = Object.assign({}, ...checkbox.props.style);
    assert.equal(style.borderColor, "fg-3");
    assert.equal(style.borderWidth, 1);
    assert.equal(style.width, 20);
    assert.equal(style.height, 20);
    assert.equal(style.borderRadius, 10);
    assert.equal(find(children[checkIndex], "AppIcon").props.size, 13);
  }
});
