import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const id = "11111111-1111-4111-8111-111111111111";
async function load(storage: {
  getItem: () => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
}) {
  const source = await readFile(
    new URL("../src/infrastructure/rtc/device-id.ts", import.meta.url),
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exports: any = {};
  let generated = 0;
  runInNewContext(compiled, {
    exports,
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "expo-clipboard") return { setStringAsync: async () => {} };
      if (name === "@/domain/rtc/participant")
        return {
          participantID: (v: any) => v.principal_id ?? v.user_id,
          participantMatches: (v: any, id: string) =>
            v.principal_id === id || v.user_id === id,
        };

      if (name === "@react-native-async-storage/async-storage")
        return { __esModule: true, default: storage };
      if (name === "react-native") return { Platform: { OS: "ios" } };
      if (name.endsWith("rtc/rtc-device-id"))
        return {
          rtcDeviceID: () => {
            throw new Error("native must use Expo UUID");
          },
        };
      if (name === "expo-crypto")
        return {
          randomUUID: () => {
            generated++;
            return id;
          },
        };
      throw new Error(name);
    },
  });
  return {
    get: exports.getRTCRingDeviceID as () => Promise<string>,
    generated: () => generated,
  };
}

test("push registration and controller share one persisted device ID across concurrent startup and restart", async () => {
  let persisted: string | null = null;
  let writes = 0;
  const storage = {
    getItem: async () => persisted,
    setItem: async (_key: string, value: string) => {
      writes++;
      persisted = value;
    },
  };
  const first = await load(storage);
  assert.deepEqual(await Promise.all([first.get(), first.get(), first.get()]), [
    id,
    id,
    id,
  ]);
  assert.equal(writes, 1);
  assert.equal(first.generated(), 1);
  const restarted = await load(storage);
  assert.equal(await restarted.get(), id);
  assert.equal(restarted.generated(), 0);
});

test("unavailable native storage keeps a single process device ID", async () => {
  const h = await load({
    getItem: async () => {
      throw new Error("disabled");
    },
    setItem: async () => {
      throw new Error("disabled");
    },
  });
  assert.equal(await h.get(), id);
  assert.equal(await h.get(), id);
  assert.equal(h.generated(), 1);
});
