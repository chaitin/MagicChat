import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentAccess } from "../src/adapters/sdk/document-session.ts";

test("integration results stay with the original login cycle while native credential rotation keeps it valid", async () => {
  let cycle = 1,
    active = true;
  const access = createDocumentAccess(
    { id: "server", url: "https://chat.example", userId: "alice" },
    {
      currentCycle: () => {
        if (!active) throw Error("account_changed");
        return cycle;
      },
      read: async () =>
        JSON.stringify({ success: true, data: { file_type: "md" } }),
      releaseFile: async () => {},
    },
  );
  const original = access.capture();
  await original.read("document");
  // Native token rotation does not replace the authenticated SDK instance.
  await original.read("document");
  cycle++;
  await assert.rejects(original.read("document"), /account_changed/);
  await access.capture().read("document");
  active = false;
  await assert.rejects(original.read("document"), /account_changed/);
});
