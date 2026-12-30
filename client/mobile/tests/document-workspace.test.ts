import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentWorkspaceSource } from "@/data/documents/workspace-source";
import { testIntegrations } from "./sdk-test-host.ts";
const target = {
  id: "server-a",
  url: "https://chat.example",
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

test("document navigation resolves through the account core without exposing its credential to the WebView", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, target.url + "/api/client/documents/workspace");
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer test-session-token",
    );
    return Response.json({
      success: true,
      data: {
        url: "https://docs.example/studio/",
        origins: ["https://docs.example"],
        identity_origin: target.url,
      },
    });
  });
  const sdk = await testIntegrations(target);
  t.after(() => sdk.close());
  const source = await createDocumentWorkspaceSource(target, {}, sdk);
  assert.equal(source.uri, "https://docs.example/studio/");
  assert.equal(source.editorOrigin, "https://docs.example");
  assert.deepEqual(source.headers, {});
  assert.equal(JSON.stringify(source).includes("test-session-token"), false);
});

test("a switched account cannot authenticate an old document request", async (t) => {
  const sdk = await testIntegrations(target, fetch, () => {
    throw Error("account_changed");
  });
  t.after(() => sdk.close());
  await assert.rejects(
    createDocumentWorkspaceSource(target, {}, sdk),
    /network|account|closed/,
  );
});

test("resource cards retain the integration and reject unregistered providers in the core", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      success: true,
      data: {
        url: "https://docs.example/studio/",
        origins: ["https://docs.example"],
        identity_origin: target.url,
        integrations: ["magicdoc"],
      },
    }),
  );
  const sdk = await testIntegrations(target);
  t.after(() => sdk.close());
  const source = await createDocumentWorkspaceSource(
    target,
    { integrationId: "magicdoc", resourceId: "d1" },
    sdk,
  );
  assert.equal(source.destination, "https://docs.example/studio/docs/d1");
  assert.equal(
    source.uri,
    "https://docs.example/studio/auth/login?next=%2Fstudio%2Fdocs%2Fd1",
  );
  const list = await createDocumentWorkspaceSource(target, {}, sdk);
  assert.equal(
    list.uri,
    "https://docs.example/studio/auth/login?next=%2Fstudio%2F",
  );
  const warm = await createDocumentWorkspaceSource(
    target,
    { integrationId: "magicdoc", resourceId: "d1" },
    sdk,
    list.workspace,
  );
  assert.equal(warm.uri, source.destination);
  const changed = await createDocumentWorkspaceSource(target, {}, sdk, {
    ...list.workspace,
    identity_origin: "https://other.example",
  });
  assert.equal(changed.uri, list.uri);
  await assert.rejects(
    createDocumentWorkspaceSource(
      target,
      { integrationId: "other", resourceId: "d1" },
      sdk,
    ),
    /integration_disabled/,
  );
});
