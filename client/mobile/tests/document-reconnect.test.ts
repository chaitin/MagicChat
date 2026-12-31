import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

function fixture(dirty: boolean) {
  const source = ts.createSourceFile(
    "documents-screen.tsx",
    readFileSync(
      new URL(
        "../src/features/documents/documents-screen.tsx",
        import.meta.url,
      ),
      "utf8",
    ),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let reload = "";
  function find(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "reload")
      reload = node.getText(source);
    ts.forEachChild(node, find);
  }
  find(source);
  assert.ok(reload);
  const exports: any = {};
  let attempt = 0;
  let resets = 0;
  const dialogs: any[] = [];
  const dirtyChanges: boolean[] = [];
  const script = ts.transpileModule(`export ${reload}`, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  runInNewContext(script, {
    exports,
    dirty,
    sessionRecovery: null,
    signedIn: { current: undefined },
    setDisplayed() {},
    setPresenting() {},
    loginEpoch: { current: 0 },
    fileExport: {
      reset: () => {
        resets++;
      },
    },
    Alert: { alert: (...args: any[]) => dialogs.push(args) },
    setDirty: (value: boolean) => dirtyChanges.push(value),
    setSource() {},
    setError() {},
    setAttempt: (update: (value: number) => number) => {
      attempt = update(attempt);
    },
  });
  return {
    reload: exports.reload,
    dialogs,
    dirtyChanges,
    get attempt() {
      return attempt;
    },
    get resets() {
      return resets;
    },
  };
}

test("external editor reconnect asks for confirmation and proceeds without waiting for dirty=false", () => {
  const f = fixture(true);
  f.reload();
  assert.equal(f.attempt, 0);
  assert.equal(f.resets, 0);
  assert.equal(f.dialogs.length, 1);
  const buttons = f.dialogs[0][2];
  assert.ok(buttons.some((button: any) => button.style === "cancel"));
  buttons.find((button: any) => button.text === "重新连接").onPress();
  assert.equal(f.attempt, 1);
  assert.equal(f.resets, 1);
  assert.deepEqual(f.dirtyChanges, [false]);
});
test("cancelling reconnection retains the editor; a clean editor reconnects immediately", () => {
  const dirty = fixture(true);
  dirty.reload();
  const cancel = dirty.dialogs[0][2].find(
    (button: any) => button.style === "cancel",
  );
  cancel.onPress?.();
  assert.equal(dirty.attempt, 0);
  assert.equal(dirty.resets, 0);
  assert.deepEqual(dirty.dirtyChanges, []);
  const clean = fixture(false);
  clean.reload();
  assert.equal(clean.attempt, 1);
  assert.equal(clean.resets, 1);
  assert.equal(clean.dialogs.length, 0);
});
