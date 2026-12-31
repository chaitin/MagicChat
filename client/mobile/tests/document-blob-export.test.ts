import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import {
  parseWorkspaceExportContext,
  parseStandaloneExportContext,
} from "@/domain/document-workspace-export";
import { isDocumentWorkspaceNavigation } from "../../shared/document-workspace.ts";
import { documentBlobExportScript } from "../../shared/document-file-export.ts";

const target = {
  id: "server-a",
  url: "https://chat.example",
  userId: "user-a",
};
const id = "12345678-1234-1234-1234-123456789abc";
const page = target.url + "/documents/markdown/" + id;
const editorOrigin = "https://docs.example";
const blob = "blob:" + editorOrigin + "/generated-export";
const message = {
  type: "document-download-context",
  documentType: "markdown",
  documentId: id,
  pageUrl: page,
};

test("export context must match the authenticated workspace page and document", () => {
  assert.deepEqual(parseWorkspaceExportContext(message, page, target.url), {
    documentId: id,
    documentType: "markdown",
  });
  for (const [value, url] of [
    [message, editorOrigin + "/documents/markdown/" + id],
    [message, target.url + "/documents/document/" + id],
    [{ ...message, documentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" }, page],
    [{ ...message, documentType: null }, page],
    [null, page],
  ] as const)
    assert.equal(parseWorkspaceExportContext(value, url, target.url), null);
});

function screenFixture(
  receiveWord: (...args: unknown[]) => Promise<void> = async () => {},
  focused = true,
) {
  const source = readFileSync(
    new URL("../src/features/documents/documents-screen.tsx", import.meta.url),
    "utf8",
  );
  const ast = ts.createSourceFile(
    "screen.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const component = ast.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "DocumentWorkspaceScreen",
  );
  assert.ok(component);
  const downloadsFactory = ast.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "createDocumentDownloadRuntime",
  );
  assert.ok(downloadsFactory);
  const code = ts.transpileModule(
    downloadsFactory.getText(ast) +
      "\nexports.DocumentsScreen = " +
      component.getText(ast).replace(/^export\s+/, ""),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    },
  ).outputText;
  const downloads: any[][] = [],
    alerts: any[][] = [],
    wordMessages: any[][] = [];
  const sourceState = {
    editorOrigin,
    workspace: { identity_origin: target.url, origins: [editorOrigin] },
    uri: target.url + "/api/client/auth/document-session",
    headers: { Authorization: "Bearer native-token" },
  };
  const states = [0, false, "", sourceState];
  let stateIndex = 0;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    useIntegrations: () => Promise.resolve({}),
    useIsFocused: () => focused,
    DocumentSurface: "DocumentSurface",
    DelayedLoading: "DelayedLoading",
    Platform: { OS: "ios" },
    Crypto: { randomUUID: () => "test-recovery-bridge" },
    MobileDocumentSessionRecovery: class {
      script = "";
      message() {
        return false;
      }
    },
    useAuthenticatedSession: () => target,
    useLocalSearchParams: () => ({}),
    useRouter: () => ({ back() {} }),
    useNavigation: () => ({ dispatch() {} }),
    useXGUITheme: () => ({
      colors: { background0: "white" },
      colorScheme: "light",
    }),
    documentWorkspaceThemeScript: () => "",
    documentBlobExportScript,
    DocumentExportReceiver: class {
      close() {}
      async receive(...args: unknown[]) {
        wordMessages.push(args);
        await receiveWord(...args);
        return true;
      }
    },
    useDocumentAccess: () => ({ target, capture: () => ({ isCurrent: () => true }) }),
    usePreventRemove() {},
    useEffect() {},
    useMemo: (callback: () => unknown) => callback(),
    useRef: (current: unknown) => ({ current }),
    useState: () => [states[stateIndex++], () => {}],
    parseWorkspaceExportContext,
    isDocumentWorkspaceNavigation,
    isWorkspaceDownload: () => false,
    downloadWorkspaceFile: async (...args: unknown[]) => {
      downloads.push(args);
    },
    Alert: { alert: (...args: unknown[]) => alerts.push(args) },
    View: "View",
    WebView: "WebView",
    AppHeader: "AppHeader",
    RefreshCw: "RefreshCw",
    RefreshCwData: "RefreshCw",
    ContentState: "ContentState",
    React: {
      createElement: (
        type: unknown,
        props: unknown,
        ...children: unknown[]
      ) => ({ type, props: { ...(props as object), children } }),
    },
  });
  const tree = exports.DocumentsScreen().props.children[0];
  const view = tree.props.children[1].props.children.find(
    (child: any) => child.type === "WebView",
  );
  assert.ok(view);
  return { view: view.props, downloads, alerts, wordMessages };
}

test("后台预热不触发文件下载、导出或提示", async () => {
  const f = screenFixture(undefined, false);
  for (const downloadUrl of [blob, editorOrigin + "/cache/files/example"]) {
    f.view.onFileDownload({ nativeEvent: { downloadUrl } });
  }
  f.view.onMessage({
    nativeEvent: { url: page, data: JSON.stringify(message) },
  });
  await Promise.resolve();
  assert.equal(f.alerts.length + f.downloads.length + f.wordMessages.length, 0);
});

test("rich Word exports validate both native source forms and never become Markdown downloads", async () => {
  const wordPage = target.url + "/documents/document/" + id;
  for (const sender of [wordPage, target.url]) {
    const f = screenFixture();
    const payload = {
      type: "document-file-export",
      documentType: "document",
      id: "word-1",
      documentId: id,
      pageUrl: wordPage,
      phase: "start",
      name: "note.docx",
      size: 8,
    };
    f.view.onMessage({
      nativeEvent: {
        url: sender,
        data: JSON.stringify({
          ...message,
          documentType: "document",
          pageUrl: wordPage,
        }),
      },
    });
    f.view.onMessage({
      nativeEvent: { url: editorOrigin, data: JSON.stringify(payload) },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.wordMessages.length, 0);
    f.view.onMessage({
      nativeEvent: { url: sender, data: JSON.stringify(payload) },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.wordMessages.length, 1);
    assert.equal(f.wordMessages[0][1].documentType, "document");
    assert.equal(
      f.view.injectedJavaScriptBeforeContentLoadedForMainFrameOnly,
      false,
    );
    f.view.onFileDownload({ nativeEvent: { downloadUrl: blob } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.downloads.length, 0);
  }
});

test("native Word acknowledgement waits for file consumption and reports storage failure", async () => {
  for (const fail of [false, true]) {
    let accept!: () => void, reject!: (error: Error) => void;
    const consumed = new Promise<void>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    const f = screenFixture(() => consumed);
    const scripts: string[] = [];
    f.view.ref.current = {
      injectJavaScript: (script: string) => scripts.push(script),
    };
    const wordPage = target.url + "/documents/document/" + id;
    f.view.onMessage({
      nativeEvent: {
        url: wordPage,
        data: JSON.stringify({
          ...message,
          documentType: "document",
          pageUrl: wordPage,
        }),
      },
    });
    f.view.onMessage({
      nativeEvent: {
        url: wordPage,
        data: JSON.stringify({
          type: "document-file-export",
          documentType: "document",
          id: "word-ack",
          documentId: id,
          pageUrl: wordPage,
          phase: "chunk",
          index: 4,
          base64: "UEsDBAAAAAA=",
        }),
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(scripts.length, 0);
    if (fail) reject(new Error("storage failed"));
    else accept();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(scripts.length, 1);
    let acknowledgement: any;
    runInNewContext(scripts[0], {
      window: {
        dispatchEvent: (event: any) => {
          acknowledgement = event.detail;
        },
      },
      CustomEvent: class {
        detail: unknown;
        constructor(_type: string, options: any) {
          this.detail = options.detail;
        }
      },
    });
    assert.equal(acknowledgement.id, "word-ack");
    assert.equal(acknowledgement.index, 4);
    assert.equal(acknowledgement.ok, !fail);
  }
});

test("standalone exports require the configured provider and current top-level document", () => {
  const page = editorOrigin + "/studio/docs/" + "a".repeat(32);
  const item = {
    standalone: true,
    pageUrl: page,
    documentId: "a".repeat(32),
    documentType: "document",
  };
  assert.deepEqual(
    parseStandaloneExportContext(item, editorOrigin, page, editorOrigin),
    { documentId: item.documentId, documentType: "document", standalone: true },
  );
  assert.equal(
    parseStandaloneExportContext(
      item,
      "https://other.example",
      page,
      editorOrigin,
    ),
    null,
  );
  assert.equal(
    parseStandaloneExportContext(
      item,
      page,
      editorOrigin + "/studio/docs/" + "b".repeat(32),
      editorOrigin,
    ),
    null,
  );
  assert.equal(
    parseStandaloneExportContext(
      { ...item, documentId: "b".repeat(32) },
      page,
      page,
      editorOrigin,
    ),
    null,
  );
});
