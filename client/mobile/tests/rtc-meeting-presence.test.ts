import assert from "node:assert/strict"
import test from "node:test"
import { activeAccountMeeting, meetingTakenOver } from "../../shared/meeting-presence.ts"
import type { RTCSession } from "../../integrations/typescript/meeting-media.ts"

const meeting = (patch: Partial<RTCSession> = {}) => ({
  id: "meeting", media_mode: "audio", status: "active", ended_at: null,
  lease: { session_id: "meeting", connection_id: "self", status: "connected" },
  connection: null,
  connections: [{ id: "other", status: "connected", connection_phase: "connected" },
    { id: "self", status: "connected", connection_phase: "connected" }],
  ...patch,
}) as RTCSession

test("account presence follows the lease, including a meeting in another client", () => {
  const active = meeting()
  assert.equal(activeAccountMeeting([active]), active)
  for (const patch of [
    { status: "ended" }, { status: "preparing" }, { ended_at: new Date().toISOString() },
    { lease: null }, { lease: { session_id: "another", connection_id: "self", status: "connected" } },
    { connections: [{ id: "self", status: "left", connection_phase: "left" }] },
    { connections: [{ id: "other", status: "connected", connection_phase: "connected" }] },
  ]) assert.equal(activeAccountMeeting([meeting(patch as Partial<RTCSession>)]), null)
})

test("takeover dismissal requires a retired owned connection and another device's live lease", () => {
  const retired = { id: "old", status: "left", connection_phase: "left", left_reason: "superseded" } as RTCSession["connections"][number]
  const remote = meeting({ connection: retired, connections: [retired, ...meeting().connections] })
  assert.equal(meetingTakenOver(remote, "old"), true)
  assert.equal(meetingTakenOver(remote, null), false, "merely opening details must not dismiss them")
  assert.equal(meetingTakenOver({ ...remote, status: "ended" }, "old"), false)
  assert.equal(meetingTakenOver({ ...remote, lease: null }, "old"), false)
  assert.equal(meetingTakenOver({ ...remote, lease: null, connection: { ...retired, superseded_by_other_device: true } }, "old"), true, "the server can retire the old device before replacement media is ready")
  assert.equal(meetingTakenOver({ ...remote, connection: remote.connections[2] }, "old"), false, "local recovery owns its replacement")
  assert.equal(meetingTakenOver({ ...remote, connection: { ...retired, left_reason: "left" }, connections: [] }, "old"), false)
})
