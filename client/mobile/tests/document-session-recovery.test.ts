import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  documentSessionRecoveryScript,
  documentSessionRecoveryCommand,
} from "../../shared/document-session-recovery.ts";
import { MobileDocumentSessionRecovery } from "@/data/documents/session-recovery";

const origin = "https://docs.test";
const issuer = "https://issuer.test";
const bridgeId = "native-document-bridge";
const authorize =
  issuer +
  "/oidc/authorize?client_id=magicdoc&state=state&redirect_uri=" +
  encodeURIComponent(origin + "/studio/auth/callback");
const callbackUrl = origin + "/studio/auth/callback?code=one-use&state=state";
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(
  initial: "active" | "expired" = "active",
  topFrame = true,
  pageOrigin = origin,
  external = false,
  originOnly = false,
) {
  const messages: any[] = [],
    frames: any[] = [],
    calls: any[] = [],
    broadcasts: string[] = [];
  const listeners = new Map<string, Set<(event: any) => void>>();
  const intervals = new Set<() => void>();
  const authentication = { urls: [] as string[], closed: 0 };
  const timers = new Map<number, () => void>();
  let serial = 0,
    time = 1000,
    state: string = initial,
    account = "provider-alice";
  let topPage = pageOrigin + "/studio/docs/existing";
  let response = Promise.resolve({ callbackUrl });
  class Clock extends Date {
    static now() {
      return time;
    }
  }
  class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
  class CustomEvent extends Event {
    detail: unknown;
    constructor(type: string, value: { detail: unknown }) {
      super(type);
      this.detail = value.detail;
    }
  }
  const window: any = {
    addEventListener(type: string, handler: (event: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    },
    removeEventListener(type: string, handler: (event: any) => void) {
      listeners.get(type)?.delete(handler);
    },
    dispatchEvent(event: any) {
      for (const listener of [...(listeners.get(event.type) ?? [])])
        listener(event);
    },
    ReactNativeWebView: {
      postMessage(raw: string) {
        const message = JSON.parse(raw);
        messages.push(message);
        runtime.message(
          message,
          originOnly ? new URL(topPage).origin : topPage,
        );
      },
    },
    draft: "unsaved editor content",
    fetch: async (url: string, options: any) => {
      calls.push({ url, options });
      if (url === "/studio/auth/logout") return Response.json({});
      if (state === "unavailable")
        return new Response("error", { status: 503 });
      if (state === "unauthorized") return new Response(null, { status: 401 });
      if (state === "malformed")
        return Response.json({ enabled: true, user: {} });
      return Response.json({
        enabled: true,
        user: state === "expired" ? null : { id: account },
      });
    },
  };
  window.top = topFrame ? window : {};
  const document = {
    hidden: false,
    addEventListener: window.addEventListener,
    removeEventListener: window.removeEventListener,
    createElement(tag: string) {
      assert.equal(tag, "iframe");
      const frame = {
        hidden: false,
        attributes: {} as Record<string, string>,
        src: "",
        removed: false,
        contentWindow: { location: new URL("about:blank") },
        onload: () => {},
        setAttribute(name: string, value: string) {
          this.attributes[name] = value;
        },
        remove() {
          this.removed = true;
        },
        complete() {
          this.contentWindow.location = new URL(origin + "/studio/");
          this.onload();
        },
      };
      return frame;
    },
    body: {
      appendChild(frame: any) {
        frames.push(frame);
      },
    },
  };
  const context = {
    window,
    document,
    location: new URL(topPage),
    URL,
    AbortController,
    Date: Clock,
    Event,
    CustomEvent,
    setInterval(fn: () => void) {
      intervals.add(fn);
      return fn;
    },
    clearInterval(fn: () => void) {
      intervals.delete(fn);
    },
    setTimeout(fn: () => void) {
      timers.set(++serial, fn);
      return serial;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
    BroadcastChannel: class {
      constructor(name: string) {
        assert.equal(name, "magicdoc-session");
      }
      postMessage(value: string) {
        broadcasts.push(value);
      }
      close() {}
    },
  };
  const sdkCalls: any[] = [];
  const sdk: any = Promise.resolve({
    documents: {
      reauthenticate(input: any, options: any) {
        sdkCalls.push({ input, options });
        return response;
      },
    },
  });
  const runtime = new MobileDocumentSessionRecovery({
    origin,
    issuer,
    bridgeId,
    sdk,
    currentPage: () => topPage,
    inject(script) {
      runInNewContext(script, context);
    },
    authentication: external
      ? {
          open(url) {
            authentication.urls.push(url);
          },
          navigate(url) {
            authentication.urls.push(url);
          },
          close() {
            authentication.closed++;
          },
        }
      : undefined,
  });
  runInNewContext(documentSessionRecoveryScript(origin, bridgeId), context);
  return {
    runtime,
    messages,
    frames,
    calls,
    broadcasts,
    sdkCalls,
    window,
    timers,
    authentication,
    set state(value: string) {
      state = value;
    },
    set account(value: string) {
      account = value;
    },
    set response(value: Promise<{ callbackUrl: string }>) {
      response = value;
    },
    advance(ms: number) {
      time += ms;
    },
    async tick() {
      for (const fn of intervals) fn();
      await drain();
    },
    command(
      action: Parameters<typeof documentSessionRecoveryCommand>[2],
      id?: string,
      callback?: string,
    ) {
      runInNewContext(
        documentSessionRecoveryCommand(origin, bridgeId, action, id, callback),
        context,
      );
    },
    navigate(url: string) {
      runtime.navigated(url);
      topPage = url;
      context.location = new URL(url);
    },
    get topPage() {
      return topPage;
    },
  };
}

test("原生页面提交后可补发就绪通知，不重复请求或复用过期会话", async () => {
  const f = fixture();
  await drain();
  assert.equal(f.messages.length, 1);
  f.runtime.start();
  assert.deepEqual(f.messages.map((m) => m.state), ["ready", "ready"]);
  assert.equal(f.calls.length, 1);
  f.state = "expired";
  await f.tick();
  f.runtime.start();
  assert.equal(f.messages.at(-1)?.state, "expired");
  assert.equal(f.calls.length, 2);
  assert.equal(f.frames.length, 1);
});

test("mobile recovery retains the editor and draft while a cookie-sharing sandboxed iframe reauthenticates", async () => {
  const f = fixture();
  await drain();
  f.state = "expired";
  await f.tick();
  assert.equal(f.messages.filter((m) => m.state === "expired").length, 1);
  assert.equal(f.frames.length, 1);
  assert.equal(f.frames[0].attributes.sandbox, "allow-same-origin allow-forms");
  assert.equal(f.runtime.navigation(authorize), true);
  assert.equal(f.runtime.navigation(authorize), true);
  await drain();
  assert.equal(
    f.sdkCalls.length,
    1,
    "concurrent authorization navigation is shared",
  );
  assert.equal(f.frames[0].src, callbackUrl);
  assert.equal(f.topPage, origin + "/studio/docs/existing");
  f.state = "active";
  f.frames[0].complete();
  await drain();
  assert.equal(f.frames[0].removed, true);
  assert.equal(f.window.draft, "unsaved editor content");
  assert.deepEqual(f.broadcasts, ["check"]);
  assert.equal(f.messages.at(-1).state, "recovered");
  f.runtime.close();
});

test("mobile recovery ignores transient failures, malformed sessions, and a never-authenticated browser", async () => {
  const f = fixture();
  await drain();
  for (const state of ["unavailable", "malformed"]) {
    f.state = state;
    await f.tick();
  }
  assert.equal(f.frames.length, 0);
  const anonymous = fixture("expired");
  await drain();
  assert.equal(anonymous.frames.length, 0);
  f.runtime.close();
  anonymous.runtime.close();
});

test("mobile recovery starts on 401 but caps attempts with backoff and disposes timed-out iframes", async () => {
  const f = fixture();
  await drain();
  f.state = "unauthorized";
  for (let attempt = 0; attempt < 3; attempt++) {
    await f.tick();
    assert.equal(f.frames.length, attempt + 1);
    const requestId = f.messages.findLast(
      (m) => m.state === "expired",
    ).requestId;
    if (attempt === 0) {
      for (const timeout of [...f.timers.values()]) timeout();
    } else f.command("failed", requestId);
    assert.equal(f.frames[attempt].removed, true);
    await f.tick();
    assert.equal(f.frames.length, attempt + 1);
    f.advance(130000);
  }
  await f.tick();
  assert.equal(f.frames.length, 3);
  assert.equal(f.sdkCalls.length, 0);
  f.runtime.close();
});

test("explicit logout and provider-account changes stop automatic recovery", async () => {
  const logout = fixture();
  await drain();
  await logout.window.fetch("/studio/auth/logout", { method: "POST" });
  logout.state = "expired";
  await logout.tick();
  assert.equal(logout.frames.length, 0);
  const changed = fixture();
  await drain();
  changed.account = "provider-bob";
  await changed.tick();
  changed.state = "expired";
  await changed.tick();
  assert.equal(changed.frames.length, 0);
  logout.runtime.close();
  changed.runtime.close();
});

test("reauthentication for another account never resumes the original editor", async () => {
  const f = fixture();
  await drain();
  f.state = "expired";
  await f.tick();
  f.runtime.navigation(authorize);
  await drain();
  f.account = "provider-bob";
  f.state = "active";
  f.frames[0].complete();
  await drain();
  assert.equal(f.frames[0].removed, true);
  assert.deepEqual(f.broadcasts, []);
  assert.equal(f.window.draft, "unsaved editor content");
  f.runtime.close();
});

test("closing or navigating away aborts recovery and discards late SDK authorization codes", async () => {
  for (const close of [true, false]) {
    const f = fixture();
    await drain();
    const pending = Promise.withResolvers<{ callbackUrl: string }>();
    f.response = pending.promise;
    f.state = "expired";
    await f.tick();
    f.runtime.navigation(authorize);
    await drain();
    if (close) f.runtime.close();
    else f.navigate(origin + "/studio/docs/another");
    assert.equal(f.sdkCalls[0].options.signal.aborted, true);
    pending.resolve({ callbackUrl });
    await drain();
    assert.notEqual(f.frames[0].src, callbackUrl);
    f.runtime.close();
  }
});

test("nested or untrusted frames and wrong bridge IDs cannot start native reauthentication", async () => {
  for (const f of [
    fixture("active", false),
    fixture("active", true, "https://evil.test"),
  ]) {
    await drain();
    assert.equal(f.calls.length, 0);
    assert.equal(
      f.runtime.message(
        {
          type: "document-session-recovery",
          bridgeId: "wrong",
          state: "expired",
          requestId: "x",
        },
        f.topPage,
      ),
      true,
    );
    assert.equal(f.runtime.navigation(authorize), false);
    assert.equal(f.sdkCalls.length, 0);
    f.runtime.close();
  }
});

test("Android origin-only WebMessageListener metadata recovers using the original editor", async () => {
  const f = fixture("active", true, origin, true, true);
  await drain();
  f.state = "expired";
  await f.tick();
  assert.equal(f.frames.length, 0);
  assert.deepEqual(f.authentication.urls, [
    origin + "/studio/auth/login?next=%2Fstudio%2F",
  ]);
  f.runtime.navigation(authorize);
  await drain();
  assert.equal(f.authentication.urls.at(-1), callbackUrl);
  f.state = "active";
  f.runtime.authenticationLoaded(origin + "/studio/");
  await drain();
  assert.equal(f.messages.at(-1).state, "recovered");
  assert.equal(f.authentication.closed, 1);
  assert.deepEqual(f.broadcasts, ["check"]);
  assert.equal(f.window.draft, "unsaved editor content");
  f.runtime.close();
});

test("origin-only recovery messages require the trusted bridge and current full workspace URL", async () => {
  const f = fixture("active", true, origin, true, true);
  await drain();
  const message = {
    type: "document-session-recovery",
    bridgeId,
    state: "expired",
    requestId: bridgeId + "-manual",
    page: f.topPage,
  };
  for (const [from, data] of [
    ["https://evil.test", message],
    [origin + "/studio/docs/another", message],
    [origin + "?query", message],
    [origin, { ...message, page: undefined }],
    [origin, { ...message, page: origin + "/studio/docs/another" }],
    [origin, { ...message, bridgeId: "wrong" }],
  ] as const)
    f.runtime.message(data, from);
  assert.equal(f.authentication.urls.length, 0);
  f.navigate(origin + "/studio/auth/login");
  f.runtime.message({ ...message, page: f.topPage }, origin);
  assert.equal(f.authentication.urls.length, 0);
  f.navigate("https://evil.test/studio/docs/existing");
  f.runtime.message({ ...message, page: f.topPage }, origin);
  assert.equal(f.authentication.urls.length, 0);
  f.runtime.close();
});

test("mobile recovery tolerates setup-cleanup replay without leaving a stopped runtime", async () => {
  const f = fixture();
  await drain();
  f.runtime.close();
  f.runtime.start();
  await drain();
  f.state = "expired";
  await f.tick();
  assert.equal(f.frames.length, 1);
  f.runtime.close();
  assert.equal(f.frames[0].removed, true);
});
