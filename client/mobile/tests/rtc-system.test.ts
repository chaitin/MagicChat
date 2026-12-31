import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as audioSubscriptions from "@/domain/rtc/rtc-subscriptions";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { resolveRTCPushRoute } from "@/adapters/sdk/push";
import { incomingRTCInvitations } from "@/adapters/sdk/meetings";

const bridgeSource = await readFile(
  new URL("../src/features/rtc/rtc-system.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(bridgeSource, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
}).outputText;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const connection = { connection_phase: "connected" };
const session = (id: string, actions: string[] = []) => ({
  id,
  kind: "call",
  status: "active",
  created_by: "me",
  device_ring_enabled: true,
  media_mode: "audio",
  connection,
  allowed_actions: actions,
  members: [],
  participants: [],
  invitations: [] as any[],
});

function harness(
  resolvePush?: (event: any) => Promise<string | null>,
  os = "android",
) {
  let listener: ((event: any) => void) | undefined;
  let subscriber: (() => void) | undefined;
  let pending: any = null;
  let consumeFailures = 0;
  let now = Date.now();
  let serverOffset = 0;
  const calls: string[] = [];
  const consumed: string[] = [];
  const cleared: string[] = [];
  const syncs: any[][] = [];
  let applied = true;
  let endSync: ((args: any[]) => Promise<boolean>) | undefined;
  const native = {
    syncAsync: async (...args: any[]) => {
      syncs.push(args);
      if (args[3] === "ended" && endSync) return endSync(args);
      return applied;
    },
    clearAsync: async (scope: string) => {
      calls.push("clear");
      cleared.push(scope);
    },
    endCallAsync: async () => {
      calls.push("end-native");
    },
    getPendingActionAsync: async () => pending,
    consumeActionAsync: async (id: string) => {
      if (consumeFailures > 0) {
        consumeFailures--;
        throw new Error("native storage temporarily unavailable");
      }
      consumed.push(id);
      if (pending?.eventId === id) pending = null;
    },
    addListener: (_: string, handler: (event: any) => void) => {
      listener = handler;
      return {
        remove: () => {
          listener = undefined;
        },
      };
    },
  };
  const current = session("current");
  current.invitations.push({
    id: "invitation",
    user_id: "me",
    status: "accepted",
    expires_at: new Date(now + 30000).toISOString(),
  });
  const state = {
    busy: false,
    recovering: false,
    mediaActive: true,
    enabled: true,
    sessions: [current],
    selected: current,
    microphone: true,
    camera: false,
  };
  const controller = {
    userId: "me",
    isJoining: (_sessionId: string) => false,
    serverNow: () => now + serverOffset,
    localDeadline: (value: string | null | undefined) =>
      value ? Date.parse(value) - serverOffset : null,
    getSnapshot: () => state,
    subscribe: (fn: () => void) => {
      subscriber = fn;
      return () => {
        subscriber = undefined;
      };
    },
    refresh: async () => {
      calls.push("refresh");
    },
    accept: async () => {
      calls.push("accept");
    },
    reject: async () => {
      calls.push("reject");
    },
    leave: async () => {
      calls.push("leave");
    },
    toggleMicrophone: async () => {
      calls.push("microphone");
    },
  };
  const exports: any = {};
  runInNewContext(compiled, {
    exports,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    require: (name: string) => {
      if (name === "expo-clipboard") return { setStringAsync: async () => {} };
      if (name === "@/domain/rtc/participant")
        return {
          participantID: (v: any) => v.principal_id ?? v.user_id,
          participantMatches: (v: any, id: string) =>
            v.principal_id === id || v.user_id === id,
        };

      if (name === "@/domain/rtc/rtc-subscriptions")
        return { RTCAudioSubscriptions: class {} };
      if (name === "@/domain/audio/audio-focus") return {};
      if (name === "expo-modules-core")
        return { requireOptionalNativeModule: () => native };
      if (name === "react-native")
        return {
          Platform: { OS: os },
          AppState: { addEventListener: () => ({ remove() {} }) },
        };
      if (name.endsWith("/rtc") || name.endsWith("/sdk/meetings"))
        return {
          incomingRTCInvitations,
        };
      throw new Error(name);
    },
  });
  return {
    rawEvent: (event: any) => {
      pending = event;
      listener?.(event);
    },
    state,
    calls,
    consumed,
    cleared,
    syncs,
    controller,
    now: () => now,
    serverOffset: (offset: number) => {
      serverOffset = offset;
    },
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    failConsumption: (times = 1) => {
      consumeFailures = times;
    },
    start: () =>
      exports.attachRTCSystem(
        controller,
        "account-scope",
        resolvePush,
      ) as () => void,
    update: () => subscriber?.(),
    applied: (value: boolean) => {
      applied = value;
    },
    endSync: (fn: (args: any[]) => Promise<boolean>) => {
      endSync = fn;
    },
    event: (action: string, id = "current", scope = "account-scope") => {
      pending = { id, scope, action, eventId: `${scope}:${id}:${action}` };
      listener?.(pending);
    },
  };
}

test("iOS meetings never ring, dial, or accept stale CallKit controls; direct calls still sync", async () => {
  const h = harness(undefined, "ios");
  const selected = h.state.selected;
  selected.kind = "meeting";
  selected.media_mode = "video";
  h.state.mediaActive = false;
  selected.allowed_actions = ["accept", "reject"];
  selected.invitations[0].status = "pending";
  const stop = h.start();
  h.controller.isJoining = () => true;
  h.update();
  h.controller.isJoining = () => false;
  h.state.mediaActive = true;
  selected.allowed_actions = [];
  selected.invitations[0].status = "accepted";
  h.update();
  h.event("end");
  h.event("mute");
  await settle();
  assert.deepEqual(h.syncs, []);
  assert.deepEqual(h.calls, []);
  selected.kind = "call";
  h.update();
  assert.equal(h.syncs.at(-1)?.[3], "connected");
  selected.kind = "meeting";
  h.update();
  assert.equal(h.syncs.at(-1)?.[3], "ended");
  await settle();
  h.update();
  assert.equal(h.syncs.length, 2);
  stop();
});

for (const skew of [-60000, 60000]) {
  test(`server clock skew ${skew} preserves native incoming UUID, local deadline and answer`, async () => {
    const h = harness(async () => "current");
    const serverExpiry = h.now() + 30000;
    h.state.mediaActive = false;
    h.state.selected.connection = { connection_phase: "left" };
    h.state.selected.allowed_actions = ["accept", "reject"];
    h.state.selected.invitations[0].status = "pending";
    h.advance(skew);
    h.serverOffset(-skew);
    const stop = h.start();
    await settle();
    assert.equal(h.syncs.at(-1)?.[3], "ringing");
    assert.equal(h.syncs.at(-1)?.[5], h.now() + 30000);
    assert.equal(h.syncs.at(-1)?.[6], "invitation");
    h.rawEvent({
      scope: "",
      id: "invitation",
      action: "answer",
      eventId: "clock-answer",
      grantId: "grant",
      routeToken: "opaque",
      callUUID: "invitation",
      expiresAt: String(serverExpiry),
    });
    await settle();
    assert.deepEqual(h.calls, ["accept"]);
    h.advance(30001);
    h.update();
    await settle();
    assert.equal(h.syncs.at(-1)?.[3], "ended");
    stop();
  });
}

test("native call actions reject another authenticated account scope", async () => {
  const h = harness();
  const stop = h.start();
  h.event("end", "current", "another-account");
  await settle();
  assert.deepEqual(h.calls, []);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("native answer waits for the current mutation and consumes duplicate intent once", async () => {
  const h = harness();
  h.state.selected.allowed_actions = ["accept"];
  h.state.busy = true;
  const stop = h.start();
  h.event("answer");
  await settle();
  assert.deepEqual(h.calls, []);
  h.state.busy = false;
  h.update();
  await settle();
  h.event("answer");
  await settle();
  assert.deepEqual(h.calls, ["accept"]);
  stop();
});

test("system hangup leaves a busy connected call immediately", async () => {
  const h = harness();
  const stop = h.start();
  h.state.busy = true;
  h.event("end");
  await settle();
  assert.deepEqual(h.calls, ["leave"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("system hangup interrupts a native microphone action still awaiting completion", async () => {
  const h = harness();
  let finish!: () => void;
  h.controller.toggleMicrophone = async () => {
    h.calls.push("microphone");
    h.state.busy = true;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    h.state.busy = false;
  };
  const stop = h.start();
  h.event("mute");
  await settle();
  h.event("end");
  await settle();
  assert.deepEqual(h.calls, ["microphone", "leave"]);
  assert.equal(h.consumed.length, 1);
  h.state.busy = false;
  h.state.mediaActive = false;
  h.state.sessions.push(session("next", ["accept"]));
  h.event("answer", "next");
  await settle();
  assert.deepEqual(h.calls, ["microphone", "leave", "accept"]);
  finish();
  await settle();
  assert.deepEqual(h.calls, ["microphone", "leave", "accept"]);
  assert.equal(h.consumed.length, 3);
  stop();
});

test("old session mute cannot change the current call microphone", async () => {
  const h = harness();
  h.state.sessions.push(session("old"));
  const stop = h.start();
  h.event("mute", "old");
  await settle();
  assert.deepEqual(h.calls, []);
  h.event("mute");
  await settle();
  assert.deepEqual(h.calls, ["microphone"]);
  stop();
});

test("unavailable native call UI retries on a later snapshot", async () => {
  const h = harness();
  h.applied(false);
  const stop = h.start();
  await settle();
  h.applied(true);
  h.update();
  await settle();
  assert.equal(h.syncs.length, 2);
  h.update();
  await settle();
  assert.equal(h.syncs.length, 2);
  stop();
});

test("native action for a missing session refreshes once and expires", async () => {
  const h = harness();
  const stop = h.start();
  h.event("end", "expired");
  await settle();
  h.update();
  await settle();
  assert.deepEqual(h.calls, ["refresh"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("account shutdown discards queued native actions and clears system call", async () => {
  const h = harness();
  const stop = h.start();
  h.event("end");
  stop();
  await settle();
  assert.deepEqual(h.calls, ["clear"]);
  assert.deepEqual(h.cleared, ["account-scope"]);
});

test("native speaker switch uses SDK output identifiers for each platform", async () => {
  const source = await readFile(
    new URL("../src/features/rtc/rtc-media.native.ts", import.meta.url),
    "utf8",
  );
  const compiledMedia = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  for (const [os, expected] of [
    ["ios", ["force_speaker", "default"]],
    ["android", ["speaker", "earpiece"]],
  ] as const) {
    const routes: string[] = [];
    const exports: any = {};
    runInNewContext(compiledMedia, {
      exports,
      crypto: { getRandomValues() {} },
      require: (name: string) => {
        if (name === "expo-clipboard")
          return { setStringAsync: async () => {} };
        if (name === "@/domain/rtc/participant")
          return {
            participantID: (v: any) => v.principal_id ?? v.user_id,
            participantMatches: (v: any, id: string) =>
              v.principal_id === id || v.user_id === id,
          };

        if (name === "@/domain/rtc/rtc-subscriptions")
          return audioSubscriptions;
        if (name === "@/domain/audio/audio-focus") return {};
        if (name === "expo-modules-core")
          return { requireOptionalNativeModule: () => null };
        if (name === "@livekit/react-native")
          return {
            registerGlobals() {},
            AudioSession: {
              selectAudioOutput: async (id: string) => {
                routes.push(id);
              },
            },
          };
        if (name === "react-native")
          return {
            AppRegistry: { registerHeadlessTask() {} },
            Platform: { OS: os },
          };
        return {};
      },
    });
    const media = new exports.MobileRTCMedia();
    media.room = {}; // This test isolates output identifiers for an active call.
    await media.speaker(true);
    await media.speaker(false);
    assert.deepEqual(routes, expected);
  }
});

test("cold system answer resolves only through the authenticated grant route", async () => {
  let resolved = 0;
  const h = harness(async (event) => {
    assert.equal(event.grantId, "grant");
    resolved++;
    return "current";
  });
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  h.rawEvent({
    scope: "",
    id: "invitation",
    action: "answer",
    eventId: "native-answer",
    grantId: "grant",
    routeToken: "opaque",
    callUUID: "invitation",
    expiresAt: String(Date.now() + 30000),
  });
  await settle();
  assert.equal(resolved, 1);
  assert.deepEqual(h.calls, ["accept"]);
  assert.equal(h.consumed.length, 1);
  stop();
});
test("unmatched cold push cannot accept and closes only its native UUID", async () => {
  const h = harness(async () => null);
  const stop = h.start();
  h.rawEvent({
    scope: "",
    id: "old",
    action: "answer",
    eventId: "native-stale",
    grantId: "old-grant",
    routeToken: "opaque",
    callUUID: "old",
    expiresAt: String(Date.now() + 30000),
  });
  await settle();
  assert.deepEqual(h.calls, ["end-native"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("expired native answer is consumed without network or media permission", async () => {
  let requests = 0;
  const h = harness(async () => {
    requests++;
    return "current";
  });
  const stop = h.start();
  h.rawEvent({
    scope: "",
    id: "old",
    action: "answer",
    eventId: "expired",
    grantId: "grant",
    routeToken: "opaque",
    callUUID: "old",
    expiresAt: String(h.now() - 1),
  });
  await settle();
  assert.equal(requests, 0);
  assert.deepEqual(h.calls, ["end-native"]);
  stop();
});

test("account shutdown fences a late cold-push route resolution", async () => {
  let resolve!: (value: string | null) => void;
  const h = harness(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  h.rawEvent({
    scope: "",
    id: "invitation",
    action: "answer",
    eventId: "late",
    grantId: "grant",
    routeToken: "opaque",
    callUUID: "invitation",
    expiresAt: String(Date.now() + 30000),
  });
  await settle();
  stop();
  resolve("current");
  await settle();
  assert.deepEqual(h.calls, ["clear"]);
});

test("system call remains registered while business recovery cleans the old connection", async () => {
  const h = harness();
  const stop = h.start();
  await settle();
  h.state.recovering = true;
  h.state.selected.connection = { connection_phase: "left" };
  h.update();
  await settle();
  assert.equal(h.syncs[h.syncs.length - 1][3], "connecting");
  assert.equal(
    h.syncs.some((args) => args[3] === "ended"),
    false,
  );
  h.state.recovering = false;
  h.state.selected.status = "ended";
  h.update();
  await settle();
  assert.equal(h.syncs[h.syncs.length - 1][3], "ended");
  stop();
});

test("local recovery expiry closes system call even if the last server snapshot still says connected", async () => {
  const h = harness();
  const stop = h.start();
  await settle();
  h.state.mediaActive = false;
  h.state.recovering = false;
  h.update();
  await settle();
  assert.equal(h.state.selected.connection.connection_phase, "connected");
  assert.equal(h.syncs[h.syncs.length - 1][3], "ended");
  stop();
});

test("ending system call keeps the invitation UUID rather than the business session ID", async () => {
  const h = harness();
  h.state.selected.invitations = [
    {
      id: "system-invitation",
      status: "accepted",
      expires_at: new Date(Date.now() + 30000).toISOString(),
    },
  ] as any;
  const stop = h.start();
  await settle();
  assert.equal(h.syncs.at(-1)?.[6], "system-invitation");
  h.state.mediaActive = false;
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)?.[3], "ended");
  assert.equal(h.syncs.at(-1)?.[1], "current");
  assert.equal(h.syncs.at(-1)?.[6], "system-invitation");
  stop();
});

function coldAnswer() {
  return {
    scope: "",
    id: "invitation",
    action: "answer",
    eventId: "cold-answer",
    grantId: "grant",
    routeToken: "opaque",
    callUUID: "invitation",
    expiresAt: String(Date.now() + 30000),
  };
}

test("cold answer expires during route resolution without requesting business acceptance", async () => {
  let resolve!: (id: string) => void;
  const h = harness(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  h.rawEvent(coldAnswer());
  await settle();
  h.advance(60000);
  resolve("current");
  await settle();
  assert.deepEqual(h.calls, ["end-native"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("busy controller defers cold-route requests until it can process the native intent", async () => {
  let requests = 0;
  const h = harness(async () => {
    requests++;
    return "current";
  });
  h.state.selected.allowed_actions = ["accept"];
  h.state.busy = true;
  const stop = h.start();
  h.rawEvent(coldAnswer());
  await settle();
  assert.equal(requests, 0);
  h.state.busy = false;
  h.update();
  await settle();
  assert.equal(requests, 1);
  assert.deepEqual(h.calls, ["accept"]);
  stop();
});

test("native consumption failure retries acknowledgement without repeating acceptance", async () => {
  const h = harness();
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  await settle();
  h.failConsumption();
  h.event("answer");
  await settle();
  assert.deepEqual(h.calls, ["accept"]);
  assert.equal(h.consumed.length, 0);
  h.update();
  await settle();
  assert.deepEqual(h.calls, ["accept"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("new native end supersedes an answer still resolving its route", async () => {
  let resolve!: (id: string) => void;
  const h = harness(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  h.state.selected.allowed_actions = ["accept", "reject"];
  h.state.mediaActive = false;
  h.state.selected.invitations[0].status = "pending";
  const stop = h.start();
  h.rawEvent(coldAnswer());
  await settle();
  h.event("end");
  await settle();
  assert.deepEqual(h.calls, ["reject"]);
  resolve("current");
  await settle();
  assert.deepEqual(h.calls, ["reject"]);
  assert.equal(h.consumed.length, 2);
  stop();
});

test("account shutdown fences a missing-session refresh before consuming native actions", async () => {
  let finish!: () => void;
  const h = harness();
  h.controller.refresh = async () => {
    h.calls.push("refresh");
    await new Promise<void>((done) => {
      finish = done;
    });
  };
  const stop = h.start();
  h.event("end", "missing");
  await settle();
  stop();
  finish();
  await settle();
  assert.deepEqual(h.calls, ["refresh", "clear"]);
  assert.equal(h.consumed.length, 0);
});

test("native end for an already ended session is consumed without leaving again", async () => {
  const h = harness();
  h.state.selected.status = "ended";
  const stop = h.start();
  h.event("end");
  await settle();
  assert.deepEqual(h.calls, []);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("temporary cold-route network failure retries on the next snapshot", async () => {
  let attempts = 0;
  const h = harness(async () => {
    attempts++;
    if (attempts === 1) throw new Error("offline");
    return "current";
  });
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  h.rawEvent(coldAnswer());
  await settle();
  assert.equal(attempts, 1);
  assert.deepEqual(h.calls, []);
  assert.equal(h.consumed.length, 0);
  h.update();
  await settle();
  assert.equal(attempts, 2);
  assert.deepEqual(h.calls, ["accept"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("cold-route retry after expiry closes the system call without another network attempt", async () => {
  let attempts = 0;
  const h = harness(async () => {
    attempts++;
    throw new Error("offline");
  });
  h.state.selected.allowed_actions = ["accept"];
  const stop = h.start();
  h.rawEvent(coldAnswer());
  await settle();
  h.advance(60000);
  h.update();
  await settle();
  assert.equal(attempts, 1);
  assert.deepEqual(h.calls, ["end-native"]);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("latest mute supersedes a queued unmute without briefly opening the microphone", async () => {
  const h = harness();
  h.state.microphone = false;
  const stop = h.start();
  await settle();
  h.event("unmute");
  h.event("mute");
  await settle();
  assert.deepEqual(h.calls, []);
  assert.equal(h.consumed.length, 2);
  stop();
});

test("duplicate native hangup acknowledges each delivery but only leaves once", async () => {
  const h = harness();
  const stop = h.start();
  await settle();
  h.event("end");
  await settle();
  h.event("end");
  await settle();
  assert.deepEqual(h.calls, ["leave"]);
  assert.equal(h.consumed.length, 2);
  stop();
});

function reinvited(h: ReturnType<typeof harness>) {
  h.state.mediaActive = false;
  h.state.selected.kind = "meeting";
  h.state.selected.allowed_actions = ["accept", "reject"];
  h.state.selected.invitations = [
    {
      id: "old-invitation",
      user_id: "me",
      status: "rejected",
      expires_at: new Date(Date.now() + 10000).toISOString(),
    },
    {
      id: "new-invitation",
      user_id: "me",
      status: "pending",
      expires_at: new Date(Date.now() + 30000).toISOString(),
    },
  ];
}

for (const action of ["answer", "end"]) {
  test(`old invitation ${action} cannot act on a new invitation in the same meeting`, async () => {
    const h = harness();
    reinvited(h);
    const stop = h.start();
    await settle();
    h.rawEvent({
      scope: "account-scope",
      id: "current",
      action,
      eventId: "old-" + action,
      callUUID: "old-invitation",
    });
    await settle();
    assert.deepEqual(h.calls, []);
    assert.equal(h.consumed.length, 1);
    stop();
  });
}

for (const action of ["mute", "unmute"]) {
  test(`old invitation ${action} cannot change microphone on the current connection`, async () => {
    const h = harness();
    h.state.microphone = action === "mute";
    const stop = h.start();
    await settle();
    h.rawEvent({
      scope: "account-scope",
      id: "current",
      action,
      eventId: "old-" + action,
      callUUID: "retired-invitation",
    });
    await settle();
    assert.deepEqual(h.calls, []);
    assert.equal(h.consumed.length, 1);
    stop();
  });
}

test("late system hangup after device takeover does not end the other device call", async () => {
  const h = harness();
  h.state.mediaActive = false;
  h.state.recovering = false;
  h.state.selected.connection = { connection_phase: "left" };
  const stop = h.start();
  h.rawEvent({
    scope: "account-scope",
    id: "current",
    action: "end",
    eventId: "old-device-end",
    callUUID: "invitation",
  });
  await settle();
  assert.deepEqual(h.calls, []);
  assert.equal(h.consumed.length, 1);
  stop();
});

test("new invitation during a connected meeting keeps current system UUID and connected phase", async () => {
  const h = harness();
  h.state.selected.kind = "meeting";
  const stop = h.start();
  await settle();
  const original = h.syncs.at(-1)![6];
  h.state.selected.allowed_actions = ["accept", "reject"];
  h.state.selected.invitations.push({
    id: "new-invitation",
    user_id: "me",
    status: "pending",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)![3], "connected");
  assert.equal(h.syncs.at(-1)![6], original);
  stop();
});

test("ringing uses the pending invitation rather than a later expiry in old history", async () => {
  const h = harness();
  reinvited(h);
  h.state.selected.invitations.push({
    id: "old-cancelled",
    user_id: "me",
    status: "cancelled",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  const stop = h.start();
  await settle();
  assert.equal(h.syncs.at(-1)![6], "new-invitation");
  stop();
});

for (const [action, expected] of [
  ["answer", "accept"],
  ["end", "reject"],
]) {
  test(`current re-invitation ${action} still reaches its business action`, async () => {
    const h = harness();
    reinvited(h);
    const stop = h.start();
    await settle();
    h.rawEvent({
      scope: "account-scope",
      id: "current",
      action,
      eventId: "current-" + action,
      callUUID: "new-invitation",
    });
    await settle();
    assert.deepEqual(h.calls, [expected]);
    assert.equal(h.consumed.length, 1);
    stop();
  });
}

test("system hangup leaves current meeting even when another invitation is pending", async () => {
  const h = harness();
  h.state.selected.kind = "meeting";
  const stop = h.start();
  await settle();
  h.state.selected.allowed_actions = ["accept", "reject"];
  h.state.selected.invitations.push({
    id: "later-invitation",
    user_id: "me",
    status: "pending",
    expires_at: new Date(Date.now() + 30000).toISOString(),
  });
  h.update();
  h.rawEvent({
    scope: "account-scope",
    id: "current",
    action: "end",
    eventId: "active-call-end",
    callUUID: "invitation",
  });
  await settle();
  assert.deepEqual(h.calls, ["leave"]);
  stop();
});

test("explicit rejoin after leaving binds system controls to its new media connection", async () => {
  const h = harness();
  h.state.selected.connection = {
    id: "first-connection",
    connection_phase: "connected",
  } as any;
  const stop = h.start();
  await settle();
  assert.equal(h.syncs.at(-1)![6], "first-connection");
  h.state.mediaActive = false;
  h.update();
  await settle();
  h.state.selected.connection = {
    id: "new-connection",
    connection_phase: "connected",
  } as any;
  h.state.mediaActive = true;
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)![6], "new-connection");
  h.rawEvent({
    scope: "account-scope",
    id: "current",
    action: "end",
    eventId: "first-connection-end",
    callUUID: "first-connection",
  });
  await settle();
  assert.deepEqual(h.calls, []);
  stop();
});

test("initial invitation UUID remains stable as its first media connection activates", async () => {
  const h = harness();
  reinvited(h);
  const stop = h.start();
  await settle();
  assert.equal(h.syncs.at(-1)![6], "new-invitation");
  h.state.selected.invitations.find((i) => i.id === "new-invitation").status =
    "accepted";
  h.state.selected.allowed_actions = ["leave"];
  h.state.selected.connection = {
    id: "first-media-connection",
    connection_phase: "connected",
  } as any;
  h.state.mediaActive = true;
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)![3], "connected");
  assert.equal(h.syncs.at(-1)![6], "new-invitation");
  h.rawEvent({
    scope: "account-scope",
    id: "current",
    action: "end",
    eventId: "invitation-end",
    callUUID: "new-invitation",
  });
  await settle();
  assert.deepEqual(h.calls, ["leave"]);
  stop();
});

for (const failure of ["reject", "false"] as const) {
  test(`disabling device ring retries native end after ${failure} without losing its UUID`, async () => {
    const h = harness();
    reinvited(h);
    const stop = h.start();
    await settle();
    let attempts = 0;
    h.endSync(async () => {
      attempts++;
      if (attempts > 1) return true;
      if (failure === "reject") throw new Error("native bridge unavailable");
      return false;
    });
    h.state.selected.device_ring_enabled = false;
    h.update();
    await settle();
    h.update();
    await settle();
    assert.equal(attempts, 2);
    const ends = h.syncs.filter((args) => args[3] === "ended");
    assert.equal(ends.length, 2);
    assert.equal(ends[0][6], "new-invitation");
    assert.equal(ends[1][6], "new-invitation");
    h.update();
    await settle();
    assert.equal(attempts, 2);
    stop();
  });
}

test("cold native incoming is closed after authenticated snapshot disables this device", async () => {
  const h = harness(async () => "current");
  reinvited(h);
  h.state.selected.device_ring_enabled = false;
  const stop = h.start();
  h.rawEvent({
    ...coldAnswer(),
    action: "incoming",
    callUUID: "new-invitation",
  });
  await settle();
  assert.deepEqual(h.calls, ["end-native"]);
  assert.equal(h.consumed.length, 1);
  assert.equal(
    h.syncs.some((args) => args[3] === "ringing"),
    false,
  );
  stop();
});

test("disabling ring preserves explicit authenticated acceptance of a valid invitation", async () => {
  const h = harness(async () => "current");
  reinvited(h);
  h.state.selected.device_ring_enabled = false;
  const stop = h.start();
  h.rawEvent({ ...coldAnswer(), callUUID: "new-invitation" });
  await settle();
  assert.deepEqual(h.calls, ["accept"]);
  stop();
});

test("device ring preference does not end current media or recovery", async () => {
  const h = harness();
  const stop = h.start();
  await settle();
  h.state.selected.device_ring_enabled = false;
  h.update();
  await settle();
  assert.equal(
    h.syncs.some((args) => args[3] === "ended"),
    false,
  );
  h.state.mediaActive = false;
  h.state.recovering = true;
  h.state.selected.connection = { connection_phase: "left" };
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)![3], "connecting");
  assert.equal(
    h.syncs.some((args) => args[3] === "ended"),
    false,
  );
  stop();
});

test("late native end success does not forget a replacement invitation", async () => {
  const h = harness();
  reinvited(h);
  const stop = h.start();
  await settle();
  let finish!: (value: boolean) => void;
  h.endSync(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  h.state.selected.device_ring_enabled = false;
  h.update();
  await settle();
  h.state.selected.invitations = [
    {
      id: "replacement",
      status: "pending",
      user_id: "me",
      expires_at: new Date(Date.now() + 30000).toISOString(),
    },
  ];
  h.state.selected.device_ring_enabled = true;
  h.update();
  await settle();
  finish(true);
  await settle();
  h.endSync(async () => true);
  h.state.selected.device_ring_enabled = false;
  h.update();
  await settle();
  assert.equal(h.syncs.at(-1)![3], "ended");
  assert.equal(h.syncs.at(-1)![6], "replacement");
  stop();
});

test("older close completion cannot discard a newer failed close for the same invitation", async () => {
  const h = harness();
  reinvited(h);
  const stop = h.start();
  await settle();
  const finish: Array<(value: boolean) => void> = [];
  h.endSync(
    () =>
      new Promise((resolve) => {
        finish.push(resolve);
      }),
  );
  h.state.selected.device_ring_enabled = false;
  h.update();
  await settle();
  h.state.selected.device_ring_enabled = true;
  h.update();
  await settle();
  h.state.selected.device_ring_enabled = false;
  h.update();
  await settle();
  assert.equal(finish.length, 2);
  finish[0](true);
  await settle();
  finish[1](false);
  await settle();
  h.endSync(async () => true);
  h.update();
  await settle();
  assert.equal(h.syncs.filter((args) => args[3] === "ended").length, 3);
  stop();
});

for (const outgoing of [true, false]) {
  test(
    "principal-based system call shows the other account for " +
      (outgoing ? "outgoing" : "incoming"),
    async () => {
      const h = harness();
      const current = h.state.selected as any;
      const me = {
        principal_id: "principal-me",
        user_id: "me",
        name: "My Name",
      };
      const other = {
        principal_id: "principal-other",
        user_id: "other",
        name: "Other Name",
      };
      current.created_by = outgoing
        ? (me.principal_id ?? me.user_id)
        : (other.principal_id ?? other.user_id);
      current.members = [me, other];
      current.participants = [
        { principal_id: me.principal_id },
        { principal_id: other.principal_id },
      ];
      const stop = h.start();
      await settle();
      assert.equal(h.syncs.at(-1)?.[2], "Other Name");
      stop();
    },
  );
}

for (const os of ["android", "ios"]) {
  test(
    os + " consumes a retired push route reported without HTTP status",
    async () => {
      let requests = 0;
      const client = {
        push: {
          resolve: async () => {
            requests++;
            throw Object.assign(Error("route_not_found"), {
              code: "route_not_found",
            });
          },
        },
      } as any;
      const h = harness(async (event) => {
        const route = await resolveRTCPushRoute(client, event.routeToken);
        return route?.rtcSessionId ?? null;
      }, os);
      const stop = h.start();
      h.rawEvent({
        scope: "",
        id: "old",
        action: "answer",
        eventId: "retired-route",
        grantId: "retired-grant",
        routeToken: "opaque",
        callUUID: "old",
        expiresAt: String(h.now() + 30000),
      });
      await settle();
      h.update();
      await settle();
      assert.deepEqual(h.calls, ["end-native"]);
      assert.deepEqual(h.consumed, ["retired-route"]);
      assert.equal(requests, 1);
      stop();
    },
  );
}

test("push transport errors remain retryable and successful routes retain their identity", async () => {
  const failure = Object.assign(Error("network"), { code: "network" });
  const client = {
    push: {
      resolve: async () => {
        throw failure;
      },
    },
  } as any;
  await assert.rejects(
    resolveRTCPushRoute(client, "token"),
    (error) => error === failure,
  );
  for (const code of [
    "unauthorized",
    "account_mismatch",
    "forbidden",
    "not_found",
  ])
    assert.equal(
      await resolveRTCPushRoute(
        {
          push: {
            resolve: async () => {
              throw Object.assign(Error(code), { code });
            },
          },
        } as any,
        "token",
      ),
      null,
    );
  assert.equal(
    await resolveRTCPushRoute(
      {
        push: {
          resolve: async () => {
            throw Object.assign(Error("gone"), { status: 410 });
          },
        },
      } as any,
      "token",
    ),
    null,
  );
  const route = {
    conversationId: "conversation",
    messageId: "",
    rtcSessionId: "meeting",
  };
  assert.equal(
    await resolveRTCPushRoute(
      { push: { resolve: async () => route } } as any,
      "token",
    ),
    route,
  );
});
