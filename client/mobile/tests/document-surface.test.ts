import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Exercise the callbacks passed to the native gesture recognizer, including
// cancellation and focus changes, without mounting a second document WebView.
const source = ts.createSourceFile(
  "surface.tsx",
  readFileSync(
    new URL("../src/features/documents/document-surface.tsx", import.meta.url),
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const surface = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "SurfaceView",
);
assert.ok(surface);
const code = ts.transpileModule("exports.render = " + surface.getText(source), {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(platform = "ios") {
  const settings: Record<string, any> = {};
  const gesture: object = new Proxy(
    {},
    {
      get: (_, name) => (value: unknown) => {
        settings[String(name)] = value;
        return gesture;
      },
    },
  );
  let backs = 0;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    Platform: { OS: platform },
    useWindowDimensions: () => ({ width: 400 }),
    Gesture: { Pan: () => gesture },
    GestureDetector: "GestureDetector",
    View: "View",
    StyleSheet: { absoluteFill: {} },
    React: {
      createElement: (type: unknown, props: unknown, children: unknown) => ({
        type,
        props,
        children,
      }),
    },
  });
  return {
    settings,
    get backs() {
      return backs;
    },
    render(focused = true) {
      return exports.render({
        focused,
        children: "same WebView",
        onBack: () => backs++,
      });
    },
    end(translationX: number, velocityX = 0, success = true) {
      if (settings.enabled)
        settings.onEnd({ translationX, velocityX }, success);
    },
  };
}

test("iOS document edge swipe returns through the supplied navigation action", () => {
  const f = fixture();
  const tree = f.render();
  assert.equal(f.settings.enabled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.settings.hitSlop)), {
    left: 0,
    width: 24,
  });
  assert.equal(f.settings.maxPointers, 1);
  assert.equal(f.settings.activeOffsetX, 12);
  assert.equal(f.settings.failOffsetX, -8);
  assert.deepEqual(Array.from(f.settings.failOffsetY), [-16, 16]);
  assert.equal(f.settings.runOnJS, true);
  assert.equal(tree.children.children, "same WebView");
  f.end(150);
  assert.equal(f.backs, 1, "a long swipe returns");
  f.end(30, 600);
  assert.equal(f.backs, 2, "a short fast flick returns");
});

test("cancelled, short, reverse and hidden document gestures do not navigate", () => {
  const f = fixture();
  f.render();
  f.end(150, 0, false);
  f.end(80);
  f.end(-150, -600);
  f.end(10, 600);
  assert.equal(f.backs, 0);
  const tree = f.render(false);
  assert.equal(f.settings.enabled, false);
  assert.equal(tree.children.props.pointerEvents, "none");
  f.end(150);
  assert.equal(f.backs, 0);
});

test("Android keeps its existing system back handling", () => {
  const f = fixture("android");
  f.render();
  assert.equal(f.settings.enabled, false);
  f.end(150);
  assert.equal(f.backs, 0);
});
