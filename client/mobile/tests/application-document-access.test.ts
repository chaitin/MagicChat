import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

function fixture() {
  let cycle = 1,
    current = true,
    verification = false;
  let finish!: (raw: string) => void;
  const released: string[] = [],
    calls: string[] = [];
  const session = { account: { user: { id: "alice" } }, client: {} };
  const bridge = {
    appReader: () => (operation: string) => {
      calls.push(operation);
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    },
    releaseAppFile: async (uri: string) => {
      released.push(uri);
    },
  };
  const modules: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn() },
    "@/adapters/sdk/target": { sdkAvatarServer: () => ({}) },
    "@/providers/sdk-workspace": {
      useSessionScope: () => ({
        isCurrent: () => current,
        applicationCycle: () => cycle,
      }),
    },
    "../../../modules/magicchat-sdk": { getSDKBridge: () => bridge },
    "./accounts": { needsVerification: () => verification },
  };
  const output: Record<string, any> = {};
  const code = ts.transpileModule(
    readFileSync(
      new URL(
        "../src/application/session/use-application-access.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  runInNewContext(code, {
    exports: output,
    require: (name: string) => {
      assert.ok(name in modules, name);
      return modules[name];
    },
  });
  return {
    access: output.useApplicationAccess(session),
    released,
    calls,
    finish: (raw: string) => finish(raw),
    disconnect: () => {
      cycle++;
    },
    replace: () => {
      current = false;
    },
    verify: () => {
      verification = true;
    },
  };
}
for (const transition of ["disconnect", "replace", "verify"] as const) {
  test(
    "a downloaded file is released if application access rejects after " +
      transition,
    async () => {
      const f = fixture();
      const request = f.access.read(
        "documentDownload",
        "doc",
        new AbortController().signal,
      );
      f[transition]();
      f.finish("file:///native/download");
      await assert.rejects(request);
      assert.deepEqual(f.released, ["file:///native/download"]);
    },
  );
}
test("verification blocks native document reads before invocation", async () => {
  const f = fixture();
  f.verify();
  await assert.rejects(
    f.access.read("documentMetadata", "doc", new AbortController().signal),
    /offline/,
  );
  assert.equal(f.calls.length, 0);
});
