import { integrationErrorMessage } from "../../shared/integration-error.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import {
  parseStandaloneDocuments,
  standaloneDocumentURL,
} from "../../shared/standalone-documents.ts";

const code = ts.transpileModule(
  readFileSync(
    new URL(
      "../src/features/documents/documents-screen.web.tsx",
      import.meta.url,
    ),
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
  ["https:", "http://10.10.4.141:18084", false],
  ["http:", "http://10.10.4.141:18084", true],
  ["https:", "https://docs.test", true],
] as const) {
  test(`mobile Web document list: ${protocol} host with ${origin}`, async () => {
    const states: any[] = [];
    let cursor = 0;
    let effect: () => () => void = () => () => {};
    const opened: string[] = [],
      replaced: string[] = [],
      requests: string[] = [];
    const target = { id: "chat", url: "https://chat.test", userId: "alice" };
    let generation = 1;
    let response: Promise<unknown> | undefined;
    let scopeRef: { current: unknown } | undefined;
    const jsx = (type: unknown, props: unknown) => ({ type, props });
    const exports: any = {};
    const sdk = Promise.resolve({
      documents: {
        open: async () => {
          requests.push("/api/client/documents/workspace");
          const workspace = parseStandaloneDocuments(
            response
              ? await response
              : {
                  url: `${origin}/studio/`,
                  origins: [origin],
                  identity_origin: target.url,
                },
          );
          return { workspace, url: standaloneDocumentURL(workspace) };
        },
      },
    });
    runInNewContext(code, {
      exports,
      Error,
      window: {
        location: { protocol, replace: (url: string) => replaced.push(url) },
      },
      require(name: string) {
        if (name.startsWith("@hugeicons/core-free-icons/"))
          return { default: name };
        if (name.endsWith("/integration-error"))
          return { integrationErrorMessage };
        if (name === "@/providers/integration-provider")
          return { useIntegrations: () => sdk };
        if (name === "react")
          return {
            useRef(initial: unknown) {
              return (scopeRef ??= { current: initial });
            },
            useLayoutEffect(fn: () => void) {
              fn();
            },
            useState(initial: unknown) {
              const index = cursor++;
              if (!(index in states)) states[index] = initial;
              return [
                states[index],
                (value: unknown) => {
                  states[index] = value;
                },
              ];
            },
            useEffect(fn: () => () => void) {
              effect = fn;
            },
          };
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
        if (name === "expo-router") return { useLocalSearchParams: () => ({}) };
        if (name === "react-native")
          return {
            View: "View",
            Linking: { openURL: (url: string) => opened.push(url) },
          };
        if (name === "@/components/mi-sans-text") return { Text: "Text" };
        if (name === "./document-loading-state")
          return { DocumentLoadingState: "DocumentLoadingState" };
        if (name === "@/xgui")
          return {
            XGUIButton: "Button",
            useXGUITheme: () => ({
              colors: { background0: "#ededed", textSecondary: "#737373" },
            }),
          };
        if (name === "@/providers/integration-session")
          return {
            useIntegrationGeneration: () => generation,
            useIntegrationSession: () => target,
            useAuth: () => ({ generation }),
          };
        if (name === "@/data/protected-api-client")
          return {
            createProtectedApiClient(value: unknown) {
              assert.equal(value, target);
              return {
                request: async (path: string) => {
                  requests.push(path);
                  if (response) return response;
                  return {
                    url: `${origin}/studio/`,
                    origins: [origin],
                    identity_origin: target.url,
                  };
                },
              };
            },
          };
        if (name.endsWith("/standalone-documents"))
          return { parseStandaloneDocuments, standaloneDocumentURL };
        throw new Error("Unexpected import: " + name);
      },
    });
    const render = () => {
      cursor = 0;
      return exports.DocumentsScreen();
    };
    render();
    const cleanup = effect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const tree = render();
    if (embedded) {
      assert.equal(tree.type, "View");
      const frame = tree.props.children.find(
        (child: any) => child.type === "iframe",
      );
      assert.equal(frame.props.src, `${origin}/studio/`);
      const fallback = tree.props.children[0].props.children;
      assert.equal(fallback.props.children, "独立窗口打开");
      fallback.props.onPress();
      assert.deepEqual(opened, [`${origin}/studio/`]);
    } else {
      assert.equal(tree.type, "View");
      const children = tree.props.children.filter(Boolean);
      assert.ok(children.every((child: any) => child.type !== "iframe"));
      assert.equal(children[0].props.children, "此文档服务需在新窗口打开");
      children.find((child: any) => child.type === "Button").props.onPress();
      assert.deepEqual(opened, [`${origin}/studio/`]);
    }
    assert.deepEqual(
      replaced,
      [],
      "opening the module must preserve the chat tab",
    );
    assert.deepEqual(requests, ["/api/client/documents/workspace"]);
    cleanup();

    const visibleURLs = (tree: any): string[] => {
      if (!tree || typeof tree !== "object") return [];
      return [
        ...(tree.type === "iframe" ? [tree.props.src] : []),
        ...(tree.type === "Button" && tree.props.children === "打开文档"
          ? ["open-button"]
          : []),
        ...[tree.props?.children].flat().flatMap(visibleURLs),
      ];
    };
    // The result must disappear during render, before the replacement effect runs.
    for (const field of ["id", "url", "userId", "generation"]) {
      if (field === "generation") generation++;
      else target[field as keyof typeof target] += "-next";
      const pending = Promise.withResolvers<unknown>();
      response = pending.promise;
      assert.deepEqual(
        visibleURLs(render()),
        [],
        `${field}: old result must be hidden immediately`,
      );
      const cancel = effect();
      pending.reject(new Error("新账号配置不可用"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      const failed = render();
      assert.deepEqual(
        visibleURLs(failed),
        [],
        `${field}: errors must not retain the previous URL`,
      );
      assert.equal(failed.props.children[0].props.children, "新账号配置不可用");
      cancel();
      response = undefined;
      const reload = effect();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(visibleURLs(render()).length > 0);
      reload();
    }

    const stale = Promise.withResolvers<unknown>();
    response = stale.promise;
    generation++;
    render();
    const cancelStale = effect();
    generation++;
    assert.deepEqual(visibleURLs(render()), []);
    cancelStale();
    response = Promise.reject(new Error("当前账号服务不可用"));
    const cancelCurrent = effect();
    stale.resolve({
      url: `${origin}/studio/`,
      origins: [origin],
      identity_origin: "https://chat.test",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const current = render();
    assert.deepEqual(
      visibleURLs(current),
      [],
      "late results from a previous account must be ignored",
    );
    assert.equal(
      current.props.children[0].props.children,
      "当前账号服务不可用",
    );
    cancelCurrent();
  });
}
