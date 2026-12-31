import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function fixture() {
  const requests: string[] = [];
  let finish: ((value: string) => void) | undefined;
  const output: Record<string, any> = {};
  const source = ts.transpileModule(
    readFileSync(
      new URL("../src/adapters/sdk/document-session.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  runInNewContext(source, {
    exports: output,
    AbortController,
  });
  let cycle = 1;
  const released: string[] = [];
  const access = output.createDocumentAccess(
    { id: "server", url: "https://chat.example", userId: "alice" },
    {
      currentCycle: () => cycle,
      read: (operation: string) => {
        requests.push(operation);
        return new Promise<string>((resolve) => {
          finish = resolve;
        });
      },
      releaseFile: async (uri: string) => {
        released.push(uri);
      },
    },
  );
  return {
    access,
    requests,
    released,
    nextCycle: () => cycle++,
    finish: (value: string) => finish!(value),
  };
}

test("old capture rejects before requesting after an application cycle change", async () => {
  const f = fixture();
  const old = f.access.capture();
  f.nextCycle();
  await assert.rejects(old.read("document"), /account_changed/);
  assert.equal(f.requests.length, 0);
});

test("a delayed document download releases its file after session replacement", async () => {
  const f = fixture();
  const download = f.access.capture().download("document", false);
  f.nextCycle();
  f.nextCycle();
  f.finish("file:///native/file.download");
  await assert.rejects(download, /account_changed/);
  assert.deepEqual(f.released, ["file:///native/file.download"]);
});

test("metadata is unavailable after its application cycle ends", async () => {
  const f = fixture();
  const read = f.access.capture().read("document");
  f.nextCycle();
  f.finish(JSON.stringify({ success: true, data: { file_type: "md" } }));
  await assert.rejects(read, /account_changed/);
});

test("a current download hands a releasable file URI to its caller", async () => {
  const f = fixture();
  const download = f.access.capture().download("document", true);
  f.finish("file:///native/file.download");
  const lease = await download;
  assert.equal(lease.uri, "file:///native/file.download");
  assert.equal(f.released.length, 0);
  await lease.release();
  assert.deepEqual(f.requests, ["documentOriginal"]);
  assert.deepEqual(f.released, [lease.uri]);
});
