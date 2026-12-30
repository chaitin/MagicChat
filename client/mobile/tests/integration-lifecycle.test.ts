import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createDocumentAccess } from "../src/adapters/sdk/document-session.ts";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  let scope: any;
  let slot = 0;
  let slots: any[] = [];
  let effects: (() => void)[] = [];
  const providerSlots: any[] = [];
  const targetSlots: any[] = [];
  const created: any[] = [];
  const closed: any[] = [];
  const boundTargets: any[] = [];
  let access: any;
  const equal = (a: any[], b: any[]) =>
    a?.length === b?.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    createContext: () => ({ Provider() {} }),
    useContext: () => null,
    useState(initial: any) {
      const entries = slots,
        i = slot++;
      entries[i] ??= { value: initial };
      return [
        entries[i].value,
        (value: any) => {
          entries[i].value = value;
        },
      ];
    },
    useMemo(fn: () => any, deps: any[]) {
      const i = slot++;
      if (!slots[i] || !equal(slots[i].deps, deps))
        slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useEffect(fn: () => any, deps: any[]) {
      const entries = slots,
        i = slot++;
      if (!entries[i] || !equal(entries[i].deps, deps))
        effects.push(() => {
          entries[i]?.cleanup?.();
          entries[i] = { deps, cleanup: fn() };
        });
    },
  };
  const modules: Record<string, any> = {
    react,
    "react/jsx-runtime": { jsx: (type: any, props: any) => ({ type, props }) },
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@/providers/sdk-workspace": { useSessionScope: () => scope },
    "@/adapters/sdk/target": {
      sdkAvatarServer: (account: any) => ({
        id: account.serverId,
        url: account.serverUrl,
      }),
    },
    "../../../modules/magicchat-sdk": {
      getSDKBridge: () => ({
        appReader: (target: any) => {
          boundTargets.push(target);
          return async () => JSON.stringify({ success: true, data: {} });
        },
        releaseAppFile: async () => {},
      }),
    },
    "./accounts": { needsVerification: () => false },
    "@/adapters/sdk/document-session": { createDocumentAccess },
    "@/adapters/sdk/integrations": {
      createSessionIntegrations: () => {
        const client = {
          modules: { watch: async () => {} },
          subscribe: () => () => {},
          close: async () => {
            closed.push(client);
          },
        };
        created.push(client);
        return Promise.resolve(client);
      },
    },
  };
  function load(path: string, extra = "") {
    const exports: Record<string, any> = {};
    const source = readFileSync(
      new URL("../src/" + path, import.meta.url),
      "utf8",
    );
    const compiled = ts.transpileModule(source + extra, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    runInNewContext(compiled, {
      exports,
      require: (name: string) => {
        assert.ok(name in modules, name);
        return modules[name];
      },
    });
    return exports;
  }
  const application = load("application/session/use-application-access.ts");
  modules["@/application/session/use-application-access"] = {
    useApplicationAccess: (session: any) => {
      access = application.useApplicationAccess(session);
      return access;
    },
  };
  const provider = load(
    "providers/integration-provider.tsx",
    "\nexport { BoundIntegrationProvider };",
  );
  const target = load("providers/integration-session.ts");
  const isCurrent = (candidate: any) =>
    candidate.client === scope.session.client;
  const applicationCycle = () => 1;
  return {
    created,
    closed,
    boundTargets,
    access: () => access,
    render(session: any, generation = 1) {
      scope = { session, generation, isCurrent, applicationCycle };
      slot = 0;
      slots = providerSlots;
      effects = [];
      const tree = provider.BoundIntegrationProvider({
        session,
        generation,
        children: null,
      });
      effects.forEach((effect) => effect());
      slot = 0;
      slots = targetSlots;
      const identity = target.useIntegrationSession();
      return {
        documents: tree.props.value,
        integration: tree.props.children.props.children.props.value,
        identity,
      };
    },
  };
}
const session = () => ({
  client: { subscribe: () => () => {} },
  account: {
    key: "account-a",
    serverId: "s",
    serverUrl: "https://chat.example",
    userId: "alice",
    user: { id: "alice", name: "Alice", nickname: "old", avatar: "old-avatar" },
  },
});

test("profile changes keep the integration, document lease, target and native reader on the same Client", async () => {
  const f = fixture(),
    first = session();
  const before = f.render(first);
  const lease = before.documents.capture();
  await settle();
  const ready = f.render(first);
  assert.ok(ready.integration);
  const reader = f.access().read;
  const after = f.render({
    ...first,
    account: {
      ...first.account,
      user: { ...first.account.user, nickname: "new", avatar: "new-avatar" },
    },
  });
  await settle();
  assert.equal(f.created.length, 1);
  assert.equal(f.closed.length, 0);
  assert.equal(f.boundTargets.length, 1);
  assert.equal(f.access().read, reader);
  assert.equal(f.access().user.nickname, "new");
  assert.equal(f.access().user.avatar, "new-avatar");
  assert.equal(before.documents, after.documents);
  assert.equal(before.identity, after.identity);
  assert.equal(after.integration, ready.integration);
  lease.check();
  await lease.read("document");
});

for (const kind of ["relogin", "server-switch"] as const) {
  test(
    kind +
      " closes the old integration and invalidates its captured document access",
    async () => {
      const f = fixture(),
        first = session();
      const before = f.render(first);
      const lease = before.documents.capture();
      await settle();
      const next = session();
      if (kind === "server-switch")
        next.account = {
          ...next.account,
          key: "account-b",
          serverId: "other",
          serverUrl: "https://other.example",
        };
      const ready = f.render(first);
      const after = f.render(next, 2);
      assert.equal(
        after.integration,
        null,
        "never expose the prior Client during a handoff",
      );
      await settle();
      const replacement = f.render(next, 2);
      assert.ok(replacement.integration);
      assert.notEqual(replacement.integration, ready.integration);
      assert.equal(f.created.length, 2);
      assert.equal(f.closed.length, 1);
      assert.equal(f.boundTargets.length, 2);
      assert.notEqual(after.documents, before.documents);
      assert.notEqual(after.identity, before.identity);
      assert.throws(() => lease.check(), /account_changed/);
    },
  );
}
