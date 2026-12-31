import assert from "node:assert/strict";
import test from "node:test";
import { resumeWorkspace } from "../src/application/session/account-recovery.ts";
import { sdkServerTarget } from "../src/adapters/sdk/target.ts";

for (const cached of [false, true])
  test(
    "offline restoration keeps the complete SDK-owned profile (cached=" +
      cached +
      ")",
    async () => {
      const server = {
        id: "server",
        url: "https://chat.example",
        name: "Chat",
      };
      const user = {
        id: "alice",
        name: "Stored Name",
        email: "alice@example.invalid",
        avatar: "avatar",
        nickname: cached ? "Nick" : "",
        phone: cached ? "123" : "",
      };
      const account = {
        ...sdkServerTarget(server),
        key: "account",
        userId: user.id,
        user,
        lastUsedAt: 1,
      };
      const session = {
        account,
        client: {
          account: {
            verify: async () => {
              throw Object.assign(Error("network"), { code: "network" });
            },
          },
        },
      };
      let current: typeof session | null = null;
      const restored: unknown[] = [];
      const sdk = {
        current: () => current,
        getSavedAccount: async () => account,
        switchTo: async () => {
          throw Object.assign(Error("network"), { code: "network" });
        },
        canOpenOffline: async () => true,
        restore: async (key: string, options: unknown) => {
          restored.push([key, options]);
          current = session;
          return session;
        },
        close: async () => {
          current = null;
        },
      };
      const result = await resumeWorkspace(
        sdk as any,
        [server] as any,
        account.key,
        new AbortController().signal,
      );
      assert.equal(result?.account.user, user);
      for (const field of [
        "id",
        "name",
        "email",
        "nickname",
        "phone",
        "avatar",
      ])
        assert.equal(typeof result?.account.user[field], "string");
      assert.deepEqual(restored, [[account.key, { online: false }]]);
    },
  );
