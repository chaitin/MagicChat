import { createIntegrations } from "../../integrations/dist/typescript/integrations.js";
import { desktopIntegrationHost } from "../../integrations/dist/hosts/integration-desktop.js";
const userID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sessionID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const clients: Promise<{ close(): Promise<void> }>[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await (await client).close();
});
function coreMeeting(options: any) {
  const sdk = createIntegrations({
    serverId: "test",
    serverUrl: options.chatURL,
    userId: options.userID,
    host: desktopIntegrationHost(async (op) => {
      await options.assertCurrent();
      if (op.action === "pkce") {
        const verifier = options.random() + options.random();
        return { verifier, challenge: await options.challenge(verifier) };
      }
      if (op.action === "chat") {
        if (op.path === "/rtc/launch")
          return {
            ...(await options.launch()),
            identity_origin: options.chatURL,
          };
        return options.bootstrap(
          op.body.authorize_url,
          op.body.view_transaction,
        );
      }
      const response = await options.fetcher(op.url, {
        method: op.method,
        credentials: "omit",
        redirect: "error",
        headers: {
          ...op.headers,
          "Content-Type": op.form
            ? "application/x-www-form-urlencoded"
            : "application/json",
        },
        body:
          op.body == null
            ? undefined
            : op.form
              ? new URLSearchParams(op.body).toString()
              : JSON.stringify(op.body),
      });
      const value = await response.json();
      if (!response.ok)
        throw Object.assign(new Error("meeting"), {
          code:
            response.status === 401
              ? "meeting_unauthorized"
              : (value.error ?? "network"),
        });
      await options.assertCurrent();
      return value;
    }),
  });
  clients.push(sdk);
  return createMeetingSession(sdk, options.deviceID, options.ringDeviceID);
}
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { createMeetingSession } from "../src/infrastructure/rtc/meeting-session.ts";
const future = new Date(Date.now() + 3600000).toISOString();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function harness(
  options: {
    delayed?: ReturnType<typeof deferred<Response>>;
    user?: string;
    authorize?: string;
    expires?: number;
    launchURL?: string;
  } = {},
) {
  const calls: { url: string; init: RequestInit; body: any }[] = [];
  let valid = true,
    failed = false,
    logins = 0;
  let configuration = {
    url: options.launchURL ?? "https://meet.test",
    enabled: true,
  };
  let launches = 0;
  const request = coreMeeting({
    chatURL: "https://chat.test",
    userID,
    deviceID: "runtime-phone",
    ringDeviceID: async () => "installation-phone",
    launch: async () => {
      launches++;
      return configuration;
    },
    bootstrap: async (url, transaction) => {
      assert.equal(
        url,
        options.authorize ?? "https://chat.test/oidc/authorize?state=state",
      );
      assert.equal(transaction, "transaction");
      return {
        code: "bootstrap",
        consume_url: "https://chat.test/oidc/native-session",
      };
    },
    random: randomUUID,
    challenge: async (value) =>
      createHash("sha256").update(value).digest("base64url"),
    assertCurrent: async () => {
      if (!valid) throw new Error("stale-account");
    },
    fetcher: async (url, init = {}) => {
      url = String(url);
      const headers = new Headers(init.headers);
      const body =
        typeof init.body === "string"
          ? headers.get("Content-Type") === "application/json"
            ? JSON.parse(init.body)
            : Object.fromEntries(new URLSearchParams(init.body))
          : undefined;
      calls.push({ url, init, body });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.notEqual(headers.get("Authorization"), "Bearer chat-login-token");
      if (url.endsWith("/native/login")) {
        logins++;
        assert.equal(headers.get("Authorization"), null);
        assert.equal(body.challenge.length, 43);
        return json({
          transaction: "transaction",
          authorize_url:
            options.authorize ?? "https://chat.test/oidc/authorize?state=state",
        });
      }
      if (url === "https://chat.test/oidc/native-code") {
        assert.deepEqual(body, {
          code: "bootstrap",
          view_transaction: "transaction",
        });
        assert.equal(headers.get("Authorization"), null);
        return json({ code: "code", state: "state" });
      }
      if (url.endsWith("/native/session")) {
        if (options.delayed) return options.delayed.promise;
        return json({
          token: "meet-token",
          expires_at: new Date(
            Date.now() + (options.expires ?? 3600000),
          ).toISOString(),
          auth_session_id: "meet-auth",
          principal: { id: "principal", user_id: options.user ?? userID },
        });
      }
      assert.ok(
        [
          "https://meet.test",
          "https://replacement.test",
          "http://meet.test",
          "http://10.10.4.141:18084",
        ].includes(new URL(url).origin),
      );
      assert.equal(headers.get("Authorization"), "Bearer meet-token");
      if (failed) {
        failed = false;
        return json({ error: "authentication_required" }, 401);
      }
      if (url.endsWith("/api/v1/preferences"))
        return json({ receive_calls: "members", do_not_disturb: false });
      return json({ ok: true });
    },
  });
  return {
    request,
    calls,
    configure(url: string, enabled: boolean) {
      configuration = { url, enabled };
    },
    get launches() {
      return launches;
    },
    get logins() {
      return logins;
    },
    switchAccount() {
      valid = false;
    },
    failNext() {
      failed = true;
    },
  };
}
test("logs in once and sends business requests directly to Meet", async () => {
  const h = harness();
  await Promise.all([
    h.request.request("/rtc/capabilities"),
    h.request.request("/rtc/preferences"),
  ]);
  assert.equal(h.logins, 1);
  await h.request.request(
    `/rtc/sessions/${sessionID}/invitations`,
    "POST",
    { user_ids: ["bob"] },
    "same-intent",
  );
  const invite = h.calls.at(-1)!;
  assert.equal(
    invite.url,
    `https://meet.test/api/v1/meetings/${sessionID}/invite`,
  );
  assert.deepEqual(invite.body, { principal_ids: ["bob"] });
  assert.equal(
    new Headers(invite.init.headers).get("Idempotency-Key"),
    "same-intent",
  );
  assert.equal(
    new Headers(invite.init.headers).get("X-RTC-Ring-Device-ID"),
    "installation-phone",
  );
  await h.request.close();
  assert.equal(h.calls.at(-1)?.url, "https://meet.test/api/v1/native/logout");
});
test("fences account switches and keeps host login after meeting credential expiry", async () => {
  const h = harness();
  await h.request.request("/rtc/capabilities");
  h.failNext();
  await h.request.request("/rtc/preferences");
  assert.equal(h.logins, 2, "expired meeting credentials refresh without invalidating the chat account");
  await h.request.request("/rtc/preferences");
  assert.equal(h.logins, 2);
  const before = h.calls.length;
  h.switchAccount();
  await assert.rejects(h.request.request("/rtc/sessions/active"), /network/);
  assert.equal(h.calls.length, before);
});
test("cleans up a login completing after controller close", async () => {
  const pending = deferred<Response>();
  const h = harness({ delayed: pending });
  const operation = h.request.request("/rtc/sessions/active");
  while (!h.calls.some((c) => c.url.endsWith("/native/session")))
    await new Promise((r) => setTimeout(r, 0));
  await h.request.close();
  pending.resolve(
    new Response(
      JSON.stringify({
        token: "meet-token",
        expires_at: future,
        auth_session_id: "meet-auth",
        principal: { id: "principal", user_id: userID },
      }),
      { status: 200 },
    ),
  );
  await assert.rejects(operation, /closed|account_mismatch/);
  assert.equal(h.calls.at(-1)?.url, "https://meet.test/api/v1/native/logout");
  assert.equal(
    h.calls.some((c) => c.url.includes("/meetings/active")),
    false,
  );
});
test("rejects foreign issuer and revokes mismatched account credentials", async () => {
  const foreign = harness({
    authorize: "https://foreign.test/oidc/authorize?state=state",
  });
  await assert.rejects(
    foreign.request.request("/rtc/capabilities"),
    /invalid_authorize/,
  );
  assert.equal(foreign.calls.length, 1);
  const wrong = harness({ user: "bob" });
  await assert.rejects(
    wrong.request.request("/rtc/capabilities"),
    /account_mismatch/,
  );
  assert.equal(
    wrong.calls.at(-1)?.url,
    "https://meet.test/api/v1/native/logout",
  );
});

for (const configuration of [
  { url: "https://replacement.test", enabled: true },
  { url: "", enabled: false },
  { url: "https://replacement.test", enabled: false },
])
  test(`renewal keeps the established origin after configuration changes to ${JSON.stringify(configuration)}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const h = harness({ expires: 1000 });
    await h.request.request(`/rtc/sessions/${sessionID}`);
    h.configure(configuration.url, configuration.enabled);
    t.mock.timers.tick(3600000);
    await h.request.request(
      `/rtc/sessions/${sessionID}/leave`,
      "POST",
      {},
      "leave-intent",
    );
    assert.equal(
      h.calls.at(-1)?.url,
      `https://meet.test/api/v1/meetings/${sessionID}/leave`,
    );
    assert.equal(h.logins, 2);
    assert.equal(h.launches, 1, "renewal must not reload the launcher");
    assert.ok(
      h.calls.every((c) => !c.url.startsWith("https://replacement.test")),
    );
    await h.request.close();
    assert.equal(h.request.origin, "");
    if (configuration.enabled) {
      await h.request.request("/rtc/preferences");
      assert.equal(h.request.origin, "https://replacement.test");
    } else
      await assert.rejects(
        h.request.request("/rtc/preferences"),
        /meeting_disabled/,
      );
  });

for (const [url, expected] of [
  ["https://MEET.TEST:443", "https://meet.test"],
  ["https://meet.test/", "https://meet.test"],
  ["http://MEET.TEST:80/", "http://meet.test"],
  ["http://10.10.4.141:18084/", "http://10.10.4.141:18084"],
])
  test(`accepts structurally valid meeting origin ${url}`, async () => {
    const h = harness({ launchURL: url });
    await h.request.request("/rtc/preferences");
    assert.equal(h.request.origin, expected);
    assert.equal(h.calls.at(-1)?.url, `${expected}/api/v1/preferences`);
  });
for (const url of [
  "https://user:pass@meet.test",
  "https://meet.test/path",
  "https://meet.test?token=secret",
  "https://meet.test#fragment",
  "ftp://meet.test",
])
  test(`rejects invalid configured meeting origin ${url}`, async () => {
    const h = harness({ launchURL: url });
    await assert.rejects(
      h.request.request("/rtc/preferences"),
      /invalid_origin/,
    );
    assert.equal(h.calls.length, 0);
  });
