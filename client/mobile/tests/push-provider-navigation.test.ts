import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { PushNotificationCoordinator } from "@/notifications/push-notification-coordinator";

const source = ts.transpileModule(
  await readFile(
    new URL("../src/providers/push-provider.tsx", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function harness() {
  const target = { id: "server", url: "https://chat.test", userId: "me" };
  const active = { accountId: "account", generation: 1, target };
  let navigationKey: string | undefined;
  let pathname = "/";
  let bootstrap = false;
  let identity: unknown;
  let response: unknown = {
    notification: {
      date: Date.now(),
      request: {
        identifier: "cold-local",
        content: {
          data: {
            conversationId: "conversation",
            accountId: active.accountId,
            generation: 1,
            serverId: target.id,
            serverUrl: target.url,
            userId: target.userId,
          },
        },
      },
    },
  };
  const navigated: unknown[] = [];
  let clears = 0;
  const router = {
    push: (href: unknown) => {
      assert.ok(
        navigationKey && pathname !== "/" && pathname !== "/init" && bootstrap,
      );
      navigated.push(href);
    },
  };
  const coordinator = { configure: () => true, triggerSynchronization() {} };
  const slots: { value?: unknown; deps?: unknown[]; cleanup?: () => void }[] =
    [];
  let cursor = 0;
  const effects: (() => void)[] = [];
  function hook() {
    return (slots[cursor++] ??= {});
  }
  const exports: { PushProvider?: (props: object) => unknown } = {};
  runInNewContext(source, {
    exports,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react/jsx-runtime")
        return { jsx: () => null, jsxs: () => null };
      if (name === "react")
        return {
          useRef: (initial: unknown) => {
            const s = hook();
            return (s.value ??= { current: initial });
          },
          useState: (initial: unknown) => {
            const s = hook();
            if (!("value" in s))
              s.value = typeof initial === "function" ? initial() : initial;
            return [
              s.value,
              (next: unknown) => {
                s.value = typeof next === "function" ? next(s.value) : next;
              },
            ];
          },
          useMemo: (fn: () => unknown, deps: unknown[]) => {
            const s = hook();
            if (!s.deps || deps.some((value, i) => value !== s.deps![i])) {
              s.deps = deps;
              s.value = fn();
            }
            return s.value;
          },
          useEffect: (fn: () => (() => void) | void, deps: unknown[]) => {
            const s = hook();
            if (!s.deps || deps.some((value, i) => value !== s.deps![i])) {
              s.cleanup?.();
              s.deps = deps;
              effects.push(() => {
                s.cleanup = fn() || undefined;
              });
            }
          },
          useLayoutEffect: (fn: () => (() => void) | void, deps: unknown[]) => {
            const s = hook();
            if (!s.deps || deps.some((value, i) => value !== s.deps![i])) {
              s.cleanup?.();
              s.deps = deps;
              effects.push(() => {
                s.cleanup = fn() || undefined;
              });
            }
          },
        };
      if (name === "expo-router")
        return {
          useRouter: () => router,
          usePathname: () => pathname,
          useRootNavigationState: () =>
            navigationKey ? { key: navigationKey } : undefined,
        };
      if (name === "react-native")
        return {
          Platform: { OS: "ios" },
          AppState: {
            currentState: "active",
            addEventListener: () => ({ remove() {} }),
          },
        };
      if (name === "expo-notifications")
        return {
          addPushTokenListener: () => ({ remove() {} }),
          addNotificationResponseReceivedListener: () => ({ remove() {} }),
          getLastNotificationResponseAsync: async () => response,
          clearLastNotificationResponse: () => {
            response = null;
            clears++;
          },
        };
      if (name.endsWith("/rtc-push-registration"))
        return { onVoIPTokenChanged: () => ({ remove() {} }) };
      if (name.endsWith("/jpush-registration"))
        return {
          addJPushNotificationResponseListener: () => ({ remove() {} }),
          clearLastJPushNotificationResponse: async () => {},
          getLastJPushNotificationResponse: async () => null,
        };
      if (name.endsWith("/push-presence"))
        return {
          createPushPresenceReporter: () => ({ report() {}, stop() {} }),
          PUSH_PRESENCE_HEARTBEAT_MS: 1000,
        };
      if (name.endsWith("/push-private-server-api"))
        return { reportPushPresence: async () => {} };
      if (name.endsWith("/api-client"))
        return { ApiRequestError: class extends Error {} };
      if (name.endsWith("/push-notification-coordinator"))
        return { PushNotificationCoordinator };
      if (name.endsWith("/push-registration-store"))
        return {
          loadPendingPushRoutes: async () => [],
          loadPushDelegation: async () => null,
        };
      if (name.endsWith("/push-types"))
        return { getPushRetryDelay: () => 1000 };
      if (name.endsWith("/use-push-reminder"))
        return { PushReminderDialog() {} };
      if (name.endsWith("/auth-provider"))
        return {
          useAuth: () => ({
            active,
            isAuthenticated: true,
            isHydrated: true,
            isSigningOut: false,
          }),
        };
      if (name.endsWith("/push-runtime-state"))
        return {
          setCurrentPushIdentity: (next: unknown) => {
            identity = next;
          },
          isCurrentPushIdentity: (value: unknown) => value === identity,
        };
      if (name.endsWith("/push-coordinator-provider"))
        return { usePushCoordinator: () => coordinator };
      if (name.endsWith("/client-data-provider"))
        return {
          useClientDataStatus: () => ({
            isMessageBootstrapComplete: bootstrap,
          }),
        };
      if (name.endsWith("/realtime-context"))
        return { useRealtime: () => ({ ready: true }) };
      throw new Error(name);
    },
  });
  return {
    navigated,
    get clears() {
      return clears;
    },
    set navigationKey(value: string | undefined) {
      navigationKey = value;
    },
    set pathname(value: string) {
      pathname = value;
    },
    set bootstrap(value: boolean) {
      bootstrap = value;
    },
    async render() {
      cursor = 0;
      exports.PushProvider!({});
      effects.splice(0).forEach((fn) => fn());
      for (let i = 0; i < 30; i++) await Promise.resolve();
    },
    close() {
      slots.forEach((s) => s.cleanup?.());
    },
  };
}

for (const first of ["navigation", "bootstrap"])
  test(`cold-start local notification waits for initialization (first=${first})`, async () => {
    const h = harness();
    try {
      await h.render();
      if (first === "navigation") h.navigationKey = "root";
      else h.bootstrap = true;
      await h.render();
      assert.equal(h.navigated.length, 0);
      h.navigationKey = "root";
      h.bootstrap = true;
      h.pathname = "/init";
      await h.render();
      assert.equal(h.navigated.length, 0);
      assert.equal(h.clears, 0);
      h.pathname = "/messages";
      await h.render();
      assert.equal(h.navigated.length, 1);
      assert.equal(h.clears, 1);
      await h.render();
      assert.equal(h.navigated.length, 1);
    } finally {
      h.close();
    }
  });
