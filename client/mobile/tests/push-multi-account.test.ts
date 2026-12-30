import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";

import { createAccountId } from "@/application/migration/legacy-account-id";
import {
  hasActiveRemotePushDelegation,
  setActiveRemotePushTarget,
  setCurrentPushIdentity,
} from "@/notifications/push-runtime-state";
import { parsePendingPushRevocationQueue } from "@/notifications/push-types";
import { createPushRevocationQueueStore } from "@/notifications/push-revocation-queue-store";

const a = { id: "server", url: "https://a.example.com", userId: "a" };
const b = { id: "server", url: "https://b.example.com", userId: "b" };
const accountA = createAccountId(a.url, a.userId);
const accountB = createAccountId(b.url, b.userId);

test("revocation queue model contains only non-secret account/target references", async () => {
  const raw = JSON.stringify([
    {
      accountId: accountA,
      grantId: "grant",
      installationId: "installation",
      privateRevoked: false,
      queuedAt: "2026-01-01T00:00:00Z",
      target: a,
    },
  ]);
  const parsed = parsePendingPushRevocationQueue(JSON.parse(raw));
  assert.equal(parsed?.length, 1);
  assert.doesNotMatch(
    raw,
    /authorization|bearer|session.?token|sendToken|managementToken/i,
  );
  const storeSource = await readFile(
    new URL(
      "../src/notifications/push-revocation-queue-store.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(storeSource, /PENDING_REVOCATION_KEY/);
  assert.doesNotMatch(
    storeSource,
    /authorization|bearer|session.?token|sendToken|managementToken/i,
  );
});

test("AsyncStorage queue set failure is observable and retains no false durable entry", async () => {
  let persisted: string | null = null;
  const queue = createPushRevocationQueueStore({
    getItem: async () => persisted,
    removeItem: async () => {
      persisted = null;
    },
    setItem: async () => {
      throw new Error("AsyncStorage set failed");
    },
  });
  await assert.rejects(
    queue.enqueue({
      accountId: accountA,
      grantId: "grant",
      installationId: "installation",
      queuedAt: "2026-01-01T00:00:00Z",
      target: a,
    }),
    /set failed/,
  );
  assert.equal(persisted, null);
});

test("push runtime requires exact account generation and target", () => {
  const identity = { accountId: accountA, generation: 7, target: a };
  setCurrentPushIdentity(identity);
  setActiveRemotePushTarget(identity);
  assert.equal(hasActiveRemotePushDelegation(identity), true);
  assert.equal(
    hasActiveRemotePushDelegation({ ...identity, generation: 6 }),
    false,
  );
  assert.equal(
    hasActiveRemotePushDelegation({
      ...identity,
      accountId: accountB,
      target: b,
    }),
    false,
  );
  setActiveRemotePushTarget(null);
  setCurrentPushIdentity(null);
});

installIntegrationFactory((target, options) =>
  testIntegrations(target, options.fetcher, options.authenticated),
);
