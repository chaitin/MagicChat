import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function functionCode(path: string, name: string) {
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
  return ts.transpileModule(
    "exports.render = " + fn.getText(file).replace(/^export\s+/, ""),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
}

for (const platform of ["android", "ios"]) {
  test(
    platform + " skips preload while a document remains behind a conversation",
    () => {
      let retained = false;
      const callbacks = new Map<number, () => void>();
      let next = 0;
      let opens = 0;
      let cleanup: (() => void) | undefined;
      const exports: any = {};
      runInNewContext(
        functionCode("../src/app/(app)/_layout.tsx", "DocumentWarmup"),
        {
          exports,
          Platform: { OS: platform },
          useRouter: () => ({ prefetch: () => opens++ }),
          useIntegrationModules: () => ({ documentsEnabled: true }),
          useRetainedDocumentSurface: () => retained,
          usePathname: () => "/conversation/pushed-by-notification",
          useEffect(effect: () => (() => void) | undefined) {
            cleanup?.();
            cleanup = effect();
          },
          requestIdleCallback(callback: () => void) {
            callbacks.set(++next, callback);
            return next;
          },
          cancelIdleCallback(id: number) {
            callbacks.delete(id);
          },
        },
      );
      exports.render();
      assert.equal(callbacks.size, 1, "idle browsers may preload");
      retained = true;
      exports.render();
      assert.equal(
        callbacks.size,
        0,
        "mounting a surface cancels pending warmup",
      );
      exports.render();
      assert.equal(
        callbacks.size,
        0,
        "a retained background editor prevents another preload",
      );
      assert.equal(opens, 0);
      retained = false;
      exports.render();
      for (const callback of callbacks.values()) callback();
      assert.equal(
        opens,
        1,
        "preloading resumes after the last document unmounts",
      );
    },
  );
}

test("surface host reports unfocused retained documents until the last one unmounts", () => {
  let surfaces = new Map([["editor", { focused: false, children: "WebView" }]]);
  const exports: any = {};
  const retainedProvider = {};
  runInNewContext(
    functionCode(
      "../src/features/documents/document-surface.tsx",
      "DocumentSurfaceHost",
    ),
    {
      exports,
      useState: () => [surfaces, () => {}],
      Host: { Provider: {} },
      RetainedSurface: { Provider: retainedProvider },
      SurfaceView: {},
      React: {
        createElement: (type: unknown, props: any, ...children: any[]) => ({
          type,
          props,
          children,
        }),
      },
    },
  );
  const occupied = exports.render({ children: "stack" }).children[0];
  assert.equal(occupied.type, retainedProvider);
  assert.equal(occupied.props.value, true);
  surfaces = new Map();
  assert.equal(
    exports.render({ children: "stack" }).children[0].props.value,
    false,
  );
});
