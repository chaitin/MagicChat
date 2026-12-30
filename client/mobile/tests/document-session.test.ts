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
    require: () => ({
      getSDKBridge: () => ({
        appReader: () => async (operation: string) => {
          requests.push(operation);
          return new Promise<string>((resolve) => {
            finish = resolve;
          });
        },
      }),
    }),
  });
  const account = {
    key: "account-a",
    serverId: "server",
    serverUrl: "https://chat.example",
    userId: "alice",
  };
  const session = { account, client: {} };
  const target = {
    id: account.serverId,
    url: account.serverUrl,
    userId: account.userId,
  };
  return {
    api: output,
    session,
    target,
    requests,
    finish: (value: string) => finish!(value),
  };
}

test("document operations reject a different account before invoking the native vault", () => {
  const f = fixture();
  f.api.bindDocumentSession(f.session);
  assert.throws(() => f.api.documentSession({ ...f.target, userId: "bob" }));
  assert.equal(f.requests.length, 0);
});

test("a delayed document download cannot cross A to B to A session replacement", async () => {
  const f = fixture();
  f.api.bindDocumentSession(f.session);
  const download = f.api.documentSession(f.target).download("document", false);
  f.api.bindDocumentSession({
    ...f.session,
    account: { ...f.session.account, userId: "bob" },
  });
  f.api.bindDocumentSession({ ...f.session });
  f.finish("UEsDBA==");
  await assert.rejects(download, /account_changed/);
  assert.deepEqual(f.requests, ["documentDownload"]);
});

test("a document metadata result is unavailable after its owning session closes", async () => {
  const f = fixture();
  const detach = f.api.bindDocumentSession(f.session);
  const read = f.api.documentSession(f.target).read("document");
  detach();
  f.finish(JSON.stringify({ success: true, data: { file_type: "md" } }));
  await assert.rejects(read, /account_changed/);
});
