import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const code = ts.transpileModule(
  readFileSync(new URL("../src/features/rtc/notification-permission.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function fixture(os = "android", version = 35) {
  const calls: string[] = [];
  const state = { currentState: "active" };
  let allowed = false;
  let failed = false;
  const exports: { requestRTCNotifications?: () => Promise<void> } = {};
  runInNewContext(code, {
    exports,
    require: () => ({
      AppState: state,
      Platform: { OS: os, Version: version },
      PermissionsAndroid: {
        PERMISSIONS: { POST_NOTIFICATIONS: "notification" },
        check: async () => {
          calls.push("check");
          if (failed) throw Error("unavailable");
          return allowed;
        },
        request: async () => { calls.push("request"); return "denied"; },
      },
    }),
  });
  return { calls, state, request: exports.requestRTCNotifications!, allow() { allowed = true; }, fail() { failed = true; } };
}

test("RTC notification consent waits for foreground and does not repeat after denial", async () => {
  const f = fixture();
  f.state.currentState = "background";
  await f.request();
  assert.deepEqual(f.calls, []);
  f.state.currentState = "active";
  await Promise.all([f.request(), f.request()]);
  await f.request();
  assert.deepEqual(f.calls, ["check", "request"]);
});

test("RTC preserves granted notification consent", async () => {
  const f = fixture();
  f.allow();
  await f.request();
  assert.deepEqual(f.calls, ["check"]);
});

test("RTC notification checks do not block calls when the platform API fails", async () => {
  const f = fixture();
  f.fail();
  await assert.doesNotReject(f.request());
});

test("iOS and older Android versions do not use Android notification consent", async () => {
  for (const f of [fixture("ios"), fixture("android", 32)]) {
    await f.request();
    assert.deepEqual(f.calls, []);
  }
});

test("a background transition during the permission check defers the prompt", async () => {
  const f = fixture();
  const pending = f.request();
  f.state.currentState = "background";
  await pending;
  assert.deepEqual(f.calls, ["check"]);
  f.state.currentState = "active";
  await f.request();
  assert.deepEqual(f.calls, ["check", "check", "request"]);
});
