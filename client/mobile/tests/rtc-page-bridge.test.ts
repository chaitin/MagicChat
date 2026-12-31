import assert from "node:assert/strict";
import test from "node:test";
import { createMeetingPageBridge } from "../src/infrastructure/rtc/page-bridge.ts";
import { allowedMeetingPageRequest } from "../src/infrastructure/rtc/page-request-policy.ts";

const meeting = "11111111-1111-4111-8111-111111111111";
const incoming = "22222222-2222-4222-8222-222222222222";
function harness(screenShare = false) {
  const state: any = {
    selected: { id: meeting, participants: [], allowed_actions: [] },
    sessions: [],
    mediaActive: true,
    preferences: {},
  };
  const calls: any[] = [];
  const messages: any[] = [];
  let listener = () => {};
  const controller: any = {
    userId: "alice",
    getSnapshot: () => state,
    subscribe: (fn: () => void) => {
      listener = fn;
      return () => {
        listener = () => {};
      };
    },
    isJoining: () => false,
    serverNow: Date.now,
    microphoneRequest: () => null,
    accept: async (value: any) => calls.push(["accept", value.id]),
    join: async (value: any) => calls.push(["join", value.id]),
    loadPreferences: async () => calls.push(["preferences"]),
    refresh: async () => calls.push(["refresh"]),
    leave: async (value: boolean) => calls.push(["leave", value]),
    toggleMicrophone: async () => calls.push(["toggle"]),
    toggleScreen: async () => calls.push(["screen"]),
    beginResolved: async (resolve: () => Promise<unknown>, mode: string) => calls.push(["begin", await resolve(), mode]),
    openRecord: async (id: string) => calls.push(["open", id]),
  };
  const bridge = createMeetingPageBridge({
    channel: "channel-that-belongs-to-this-view",
    origin: "https://meet.test",
    controller,
    request: async (...args: any[]) => {
      calls.push(["request", ...args]);
      return { ok: true } as any;
    },
    supportsScreenShare: () => screenShare,
    resumeAudio: async () => {
      calls.push(["resumeAudio"]);
    },
    send: (value) => messages.push(value),
    copy: async (value) => {
      calls.push(["copy", value]);
    },
    speaker: async (value) => {
      calls.push(["speaker", value]);
    },
  });
  let serial = 0;
  const raw = (name: string, args: any[] = [], patch = {}) =>
    JSON.stringify({
      v: 1,
      channel: "channel-that-belongs-to-this-view",
      id: String(++serial),
      name,
      args,
      ...patch,
    });
  return {
    controller,
    state,
    calls,
    messages,
    bridge,
    raw,
    update: () => listener(),
    receive: (name: string, args: any[] = []) =>
      bridge.receive(raw(name, args), "https://meet.test/embed/native"),
  };
}
test("meeting launcher validates invitations and preserves audio and video modes", async () => {
  const h = harness();
  for (const mode of ["audio", "video"]) {
    await h.receive("begin", [[{ type: "user", id: incoming, conversation_id: meeting }], mode]);
    assert.deepEqual(h.calls.at(-1), ["begin", { targets: [{ type: "user", id: incoming, conversation_id: meeting }] }, mode]);
  }
  const count = h.calls.length;
  for (const args of [[[], "invalid"], [[{type: "admin", id: incoming, conversation_id: meeting}], "audio"], [[{type: "user", id: incoming, conversation_id: "invalid"}], "video"]]) {
    await h.receive("begin", args);
    assert.match(h.messages.at(-1).error, /无效会议邀请/);
  }
  assert.equal(h.calls.length, count);
  await h.receive("openRecord", [meeting]);
  assert.deepEqual(h.calls.at(-1), ["open", meeting]);
  h.bridge.close();
});
test("page commands use the native controller without credentials or a second media runtime", async () => {
  const h = harness();
  await h.receive("ready");
  const published = h.messages.find((m) => m.kind === "state");
  assert.equal(published.userId, "alice");
  assert.equal(published.state.selected.id, meeting);
  assert.equal(JSON.stringify(published).includes("token"), false);
  await h.receive("toggleMicrophone");
  await h.receive("leave", [true]);
  assert.deepEqual(h.calls, [["toggle"], ["leave", true]]);
  h.bridge.close();
  h.update();
  const count = h.messages.length;
  await h.receive("leave", [true]);
  assert.equal(h.messages.length, count);
  assert.equal(h.calls.length, 2);
});
test("source, channel, protocol, command and duplicate IDs cannot bypass the bridge", async () => {
  const h = harness();
  const raw = h.raw("toggleMicrophone");
  await h.bridge.receive(raw, "https://evil.test/embed/native");
  await h.bridge.receive(raw, "https://meet.test");
  await h.bridge.receive(raw, "https://meet.test/auth/callback");
  await h.bridge.receive(
    h.raw("toggleMicrophone", [], { channel: "other" }),
    "https://meet.test/embed/native",
  );
  await h.bridge.receive(
    h.raw("toggleMicrophone", [], { v: 2 }),
    "https://meet.test/embed/native",
  );
  assert.equal(h.calls.length, 0);
  await h.bridge.receive(raw, "https://meet.test/embed/native");
  await h.bridge.receive(raw, "https://meet.test/embed/native");
  assert.equal(h.calls.length, 1);
  await h.receive("constructor");
  assert.match(h.messages.at(-1).error, /不受支持/);
});

test("a native document boundary restarts IDs and discards old asynchronous replies", async () => {
  const h = harness();
  const pending = Promise.withResolvers<void>();
  h.controller.toggleMicrophone = () => pending.promise;
  const old = h.raw("toggleMicrophone");
  const received = h.bridge.receive(old, "https://meet.test/embed/native");
  h.bridge.beginDocument();
  await h.bridge.receive(
    h.raw("ready", [], { id: "1" }),
    "https://meet.test/embed/native",
  );
  assert.ok(h.messages.some((m) => m.kind === "result" && m.id === "1"));
  const count = h.messages.filter((m) => m.kind === "result").length;
  pending.resolve();
  await received;
  assert.equal(h.messages.filter((m) => m.kind === "result").length, count);
  h.bridge.close();
});
test("pending invitations are selected by the host and page supplied session objects are ignored", async () => {
  const h = harness();
  h.state.mediaActive = false;
  h.state.sessions = [
    {
      id: incoming,
      status: "ringing",
      allowed_actions: ["accept"],
      invitations: [
        {
          status: "pending",
          expires_at: new Date(Date.now() + 60000).toISOString(),
        },
      ],
    },
  ];
  await h.receive("accept", [{ id: "unauthorized-meeting" }]);
  assert.deepEqual(h.calls, [["accept", incoming]]);
});
test("page API requests are restricted to the active meeting and an explicit path/method list", async () => {
  const h = harness();
  for (const path of [
    "https://evil.test/api/v1/preferences",
    "/api/v1/native/session",
    `/api/v1/meetings/${incoming}/share-link`,
    "/api/v1/../native/session",
  ])
    await h.receive("request", [path, "POST", {}]);
  assert.equal(h.calls.length, 0);
  await h.receive("request", [
    `/api/v1/meetings/${meeting}/share-link`,
    "POST",
    { action: "enable" },
    "intent",
  ]);
  assert.deepEqual(h.calls[0], [
    "request",
    `/api/v1/meetings/${meeting}/share-link`,
    "POST",
    { action: "enable" },
    "intent",
  ]);
  assert.equal(
    allowedMeetingPageRequest("/api/v1/preferences", "DELETE"),
    false,
  );
  assert.equal(
    allowedMeetingPageRequest("/api/v1/directory/users?query=alice", "GET"),
    true,
  );
});

test("audio recovery and preference changes reach the native runtime", async () => {
  const h = harness();
  await h.receive("resumeAudio");
  await h.receive("request", [
    "/api/v1/preferences",
    "PATCH",
    { device_ring_enabled: false },
  ]);
  assert.deepEqual(
    h.calls.map((call) => call[0]),
    ["resumeAudio", "request", "preferences", "refresh"],
  );
});
test("malformed page messages are ignored without rejecting the receiver", async () => {
  const h = harness();
  for (const raw of ["null", "true", "[]", "invalid"])
    await h.bridge.receive(raw, "https://meet.test/embed/native");
  assert.equal(h.calls.length, 0);
});

test("native sharing is advertised and dispatched only by capable hosts", async () => {
  for (const enabled of [false, true]) {
    const h = harness(enabled);
    await h.receive("ready");
    assert.equal(
      h.messages.find((m) => m.kind === "state").capabilities.screenShare,
      enabled,
    );
    await h.receive("toggleScreen");
    assert.equal(
      h.calls.some((call) => call[0] === "screen"),
      enabled,
    );
    const result = h.messages.filter((m) => m.kind === "result").at(-1);
    assert.equal(!!result.error, !enabled);
    h.bridge.close();
  }
});

test("batches controller notifications and skips duplicate bridge snapshots", async () => {
  const h = harness();
  await h.receive("ready");
  assert.equal(h.messages.filter((m) => m.kind === "state").length, 1);
  h.state.busy = true;
  h.update();
  h.state.busy = false;
  h.state.camera = true;
  h.update();
  await Promise.resolve();
  assert.equal(h.messages.filter((m) => m.kind === "state").length, 2);
  h.update();
  await Promise.resolve();
  await h.receive("copy", ["hello"]);
  assert.equal(h.messages.filter((m) => m.kind === "state").length, 2);
  await h.receive("ready");
  assert.equal(h.messages.filter((m) => m.kind === "state").length, 3);
  h.state.camera = false;
  h.update();
  h.bridge.close();
  await Promise.resolve();
  assert.equal(h.messages.filter((m) => m.kind === "state").length, 3);
});

test("native layout messages reject unbounded or nonnumeric heights", async () => {
  const h = harness();
  for (const value of [0, -1, 79, 601, "180", null]) {
    await h.receive("layout", [value]);
    assert.match(h.messages.at(-1).error, /无效会议布局/);
  }
  await h.receive("layout", [176.5]);
  assert.equal(h.messages.at(-1).error, undefined);
  h.bridge.close();
});

test("native meeting page admits only scheduling and code join routes", () => {
  assert.equal(allowedMeetingPageRequest("/api/v1/scheduled-meetings", "POST"), true);
  assert.equal(allowedMeetingPageRequest("/api/v1/join-contexts", "POST"), true);
  assert.equal(allowedMeetingPageRequest(`/api/v1/join-contexts/${meeting}`, "GET"), true);
  for (const [path, method] of [["/api/v1/join-contexts", "DELETE"], ["/api/v1/scheduled-meetings", "DELETE"], ["/api/v1/join-contexts/not-an-id", "GET"], ["https://evil.test/api/v1/join-contexts", "POST"]]) {
    assert.equal(allowedMeetingPageRequest(path, method), false);
  }
});

test("code join failures return a bridge error and allow an explicit retry", async () => {
  const h = harness();
  let rejected = true;
  h.controller.joinContext = async (contextId: string) => {
    h.calls.push(["joinContext", contextId]);
    if (rejected) throw new Error("meeting_unavailable");
    return null;
  };
  try {
    await h.receive("joinContext", [incoming]);
    const failed = h.messages.filter((m) => m.kind === "result").at(-1);
    assert.match(failed.error, /meeting_unavailable/);
    assert.equal(failed.value, undefined);
    rejected = false;
    await h.receive("joinContext", [incoming]);
    const retry = h.messages.filter((m) => m.kind === "result").at(-1);
    assert.equal(retry.error, undefined);
    assert.equal(retry.value, null);
    assert.deepEqual(h.calls, [["joinContext", incoming], ["joinContext", incoming]]);
  } finally { h.bridge.close(); }
});
