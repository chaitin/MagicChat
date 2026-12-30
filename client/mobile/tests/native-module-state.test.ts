import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function component(
  path: string,
  name: string,
  environment: Record<string, unknown>,
) {
  const file = ts.createSourceFile(
    "screen.tsx",
    readFileSync(new URL(path, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const fn = file.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  assert.ok(fn);
  const code = ts.transpileModule(
    `exports.Component = ${fn.getText(file).replace(/^export\s+/, "")}`,
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
      },
    },
  ).outputText;
  const stableSDK = Promise.resolve({});
  const slots: any[] = [];
  let cursor = 0;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    usePathname: () => "/",
    ...environment,
    Context: { Provider: "Provider" },
    CallHost: "CallHost",
    CallBackground: "CallBackground",
    React: {
      createElement: (type: unknown, props: unknown) => ({ type, props }),
    },
    View: "View",
    ContentState: "ContentState",
    DocumentWorkspaceScreen: "Workspace",
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [
        slots[index],
        (value: unknown) => {
          slots[index] = value;
        },
      ];
    },
    useRef(current: unknown) {
      const index = cursor++;
      return (slots[index] ??= { current });
    },
    useMemo(fn: () => unknown, deps: unknown[]) {
      const index = cursor++;
      const current = slots[index];
      if (!current || deps.some((value, i) => value !== current.deps[i]))
        slots[index] = { deps, value: fn() };
      return slots[index].value;
    },
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) =>
      snapshot(),
    useCallback: (fn: unknown) => fn,
    useEffect() {},
  });
  return () => {
    cursor = 0;
    return exports.Component({ children: null, sdk: stableSDK });
  };
}

test("native meeting settings survive ordinary renders and close on account or login-generation changes", () => {
  let target = { id: "chat-a", url: "https://chat.test", userId: "alice" },
    generation = 1;
  let runtimes = 0;
  const render = component(
    "../src/features/rtc/rtc-provider.tsx",
    "ReadyMobileRTCProvider",
    {
      useRealtime: () => ({}),
      useAuth: () => ({ generation }),
      useIntegrationGeneration: () => generation,
      useAuthenticatedSession: () => target,
      createMeetingRuntime: () => ({
        scope: String(++runtimes),
        transport: { origin: "" },
        module: {
          subscribe() {},
          getSnapshot: () => ({ url: "https://meet.test", enabled: true }),
        },
      }),
    },
  );
  assert.equal(render().props.value.settings, false);
  render().props.value.setSettings(true);
  assert.equal(render().props.value.settings, true);
  assert.equal(runtimes, 1);
  generation++;
  assert.equal(render().props.value.settings, false);
  render().props.value.setSettings(true);
  assert.equal(render().props.value.settings, true);
  target = { ...target, userId: "bob" };
  assert.equal(render().props.value.settings, false);
  assert.equal(runtimes, 3);
});

test("native document module retains an open workspace when disabled and isolates new accounts and resource routes", () => {
  let target = { id: "chat-a", url: "https://chat.test", userId: "alice" },
    generation = 1,
    enabled = true;
  let params: Record<string, string> = {};
  const render = component(
    "../src/features/documents/documents-screen.tsx",
    "DocumentsScreen",
    {
      useIsFocused: () => true,
      useAuth: () => ({ generation }),
      useIntegrationGeneration: () => generation,
      useAuthenticatedSession: () => target,
      useIntegrationModules: () => ({ documentsEnabled: enabled }),
      useLocalSearchParams: () => params,
    },
  );
  const original = render();
  assert.equal(original.type, "Workspace");
  enabled = false;
  assert.equal(
    render().props.key,
    original.props.key,
    "disabling a module must preserve an unsaved editor",
  );
  target = { ...target, userId: "bob" };
  assert.equal(
    render().type,
    "View",
    "a different account must not inherit the old editor",
  );
  enabled = true;
  const next = render();
  assert.equal(next.type, "Workspace");
  assert.notEqual(next.props.key, original.props.key);
  generation++;
  assert.notEqual(render().props.key, next.props.key);
  const current = render().props.key;
  params = { integrationId: "magicdoc", resourceId: "another-document" };
  assert.notEqual(render().props.key, current);
});

test("首张卡片复用预载的 WebView，后续文档使用独立编辑状态", () => {
  let focused = false;
  let pathname = "/qr-webview";
  let params: Record<string, string> = {};
  const render = component(
    "../src/features/documents/documents-screen.tsx",
    "DocumentsScreen",
    {
      useIsFocused: () => focused,
      usePathname: () => pathname,
      Platform: { OS: "android" },
      useAuth: () => ({ generation: 1 }),
      useIntegrationGeneration: () => 1,
      useAuthenticatedSession: () => ({
        id: "chat",
        url: "https://chat.test",
        userId: "alice",
      }),
      useIntegrationModules: () => ({ documentsEnabled: true }),
      useLocalSearchParams: () => params,
    },
  );
  assert.equal(render(), null);
  pathname = "/";
  const warm = render().props.key;
  focused = true;
  params = { integrationId: "docs", resourceId: "one" };
  assert.equal(render().props.key, warm);
  assert.equal(render().props.key, warm);
  params = { integrationId: "docs", resourceId: "two" };
  assert.notEqual(render().props.key, warm);
});
