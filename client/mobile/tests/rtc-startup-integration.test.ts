import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../integrations/tests/fixture.mjs";
import {
  RTCController,
  incomingRTCInvitations,
} from "../src/adapters/sdk/meetings.ts";
import { createMeetingSession } from "../src/infrastructure/rtc/meeting-session.ts";

const user = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const invitation = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const connection = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
async function start(
  t: TestContext,
  options: {
    permission?: boolean;
    enabled?: boolean;
    expired?: boolean;
    expiresAfterMS?: number;
    permissionGate?: Promise<void>;
    joinGate?: Promise<void>;
  } = {},
) {
  const media: string[] = [];
  let snapshot: any = {
    id: sid,
    version: 1,
    status: "ringing",
    kind: "call",
    media_mode: "audio",
    connection: null,
    connections: [],
    participants: [
      {
        user_id: user,
        removed: false,
        audio_blocked: false,
        microphone_blocked: false,
      },
    ],
    invitations: [
      {
        id: invitation,
        user_id: user,
        status: "pending",
        expires_at: new Date(
          Date.now() +
            (options.expired ? -60000 : (options.expiresAfterMS ?? 60000)),
        ).toISOString(),
      },
    ],
    allowed_actions: ["accept", "reject"],
    server_time: new Date().toISOString(),
    room_id: "room",
  };
  const result = await fixture(t, async (op: any) => {
    snapshot = { ...snapshot, server_time: new Date().toISOString() };
    if (
      op.action === "chat" &&
      op.path === "/rtc/launch" &&
      options.enabled === false
    )
      return {
        enabled: false,
        url: "",
        identity_origin: "https://issuer.test",
      };
    if (op.url?.endsWith("/capabilities"))
      return { enabled: true, available: true };
    if (op.url?.includes("/meetings/active"))
      return { sessions: [snapshot], next_offset: 0 };
    if (op.url?.endsWith("/" + sid) && op.method === "GET") return snapshot;
    if (op.url?.endsWith("/accept")) {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        status: "active",
        allowed_actions: ["join", "leave", "end"],
      };
      return snapshot;
    }
    if (op.url?.endsWith("/reject")) {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        invitations: [{ ...snapshot.invitations[0], status: "rejected" }],
      };
      return snapshot;
    }
    if (op.url?.endsWith("/join")) {
      await options.joinGate;
      const joined = {
        id: connection,
        user_id: user,
        generation: 1,
        status: "active",
        connection_phase: "connected",
        phase_deadline: new Date(Date.now() + 20000).toISOString(),
      };
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        connection: joined,
        connections: [joined],
      };
      return {
        snapshot,
        session_id: sid,
        connection_id: connection,
        room_id: "room",
        version: snapshot.version,
        token: "meeting-only-token",
        livekit_url: "wss://media.example",
        expires_at: new Date(Date.now() + 20000).toISOString(),
        credential_status: "issued",
      };
    }
    if (op.url?.endsWith("/leave")) {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        connection: null,
        connections: [],
      };
      return snapshot;
    }
  });
  const session = createMeetingSession(
    Promise.resolve(result.client),
    "device",
    async () => "installation",
  );
  await session.ready;
  const controller = new RTCController(
    Promise.resolve(result.client),
    {
      requestPermissions: async () => {
        media.push("permissions");
        await options.permissionGate;
        if (options.permission === false)
          throw Object.assign(Error("denied"), { code: "microphone_denied" });
      },
      connect: async () => {
        media.push("connect");
      },
      disconnect: async () => {
        media.push("disconnect");
      },
      microphone: async () => {},
      camera: async () => {},
      screen: async () => {},
    } as any,
    user,
  );
  t.after(() => controller.stop());
  await controller.start();
  return {
    ...result,
    controller,
    media,
    snapshot: () => snapshot,
    end() {
      snapshot = {
        ...snapshot,
        version: snapshot.version + 1,
        status: "ended",
        connection: null,
        connections: [],
        invitations: [],
      };
    },
  };
}

for (const platform of ["ios", "android"]) {
  test(
    platform +
      " restored account discovers native incoming calls without a second chat client",
    async (t) => {
      const h = await start(t);
      assert.equal(
        incomingRTCInvitations(h.controller.getSnapshot().sessions, Date.now())
          .length,
        1,
      );
      assert.equal(
        h.calls.some(
          (op: any) =>
            op.path === "/auth/native/refresh" || op.path === "/v2/ws",
        ),
        false,
      );
      assert.equal(h.media.includes("connect"), false);
    },
  );
  test(
    platform + " answer requests permission and connects exactly once",
    async (t) => {
      const h = await start(t);
      assert.equal(await h.controller.accept(h.snapshot()), "accepted");
      assert.deepEqual(
        h.media.filter((value) => value !== "disconnect"),
        ["permissions", "connect"],
      );
      assert.equal(h.controller.getSnapshot().mediaActive, true);
      assert.equal(
        JSON.stringify(h.controller.getSnapshot()).includes(
          "meeting-only-token",
        ),
        false,
      );
    },
  );
  test(
    platform + " denied microphone never accepts or joins remotely",
    async (t) => {
      const h = await start(t, { permission: false });
      await h.controller.accept(h.snapshot());
      assert.equal(
        h.calls.some((op: any) => /\/(accept|join)$/.test(op.url ?? "")),
        false,
      );
      assert.equal(h.media.includes("connect"), false);
    },
  );
}

test("expired incoming invitation cannot request media permission", async (t) => {
  const h = await start(t, { expired: true });
  assert.equal(
    incomingRTCInvitations(h.controller.getSnapshot().sessions, Date.now())
      .length,
    0,
  );
  await h.controller.accept(h.snapshot());
  assert.equal(h.media.includes("connect"), false);
});
test("account shutdown rejects a pending join credential and discards late media", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await start(t, { joinGate: gate });
  const answer = h.controller.accept(h.snapshot()).catch(() => {});
  const deadline = Date.now() + 3000;
  while (
    !h.calls.some((op: any) => op.url?.endsWith("/join")) &&
    Date.now() < deadline
  )
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(h.calls.some((op: any) => op.url?.endsWith("/join")));
  await h.client.close();
  release();
  await answer;
  assert.equal(h.media.includes("connect"), false);
});
test("remote end invalidates an established call and releases media", async (t) => {
  const h = await start(t);
  await h.controller.accept(h.snapshot());
  h.end();
  await h.client.meetings.invalidate();
  await h.controller.refresh();
  assert.equal(h.controller.getSnapshot().mediaActive, false);
  assert.ok(h.media.includes("disconnect"));
});

test("an invitation that expires while native permission is open cannot be accepted", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await start(t, { expiresAfterMS: 2000, permissionGate: gate });
  t.after(release);
  const answer = h.controller.accept(h.snapshot());
  const deadline = Date.now() + 1000;
  while (!h.media.includes("permissions") && Date.now() < deadline)
    await new Promise((resolve) => setImmediate(resolve));
  assert.ok(h.media.includes("permissions"));
  await new Promise((resolve) =>
    setTimeout(
      resolve,
      Math.max(
        0,
        Date.parse(h.snapshot().invitations[0].expires_at) - Date.now() + 30,
      ),
    ),
  );
  release();
  assert.equal(await answer, "failed");
  assert.equal(
    h.calls.some((op: any) => /\/(accept|join)$/.test(op.url ?? "")),
    false,
  );
  assert.equal(h.media.includes("connect"), false);
});
