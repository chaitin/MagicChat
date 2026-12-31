import assert from "node:assert/strict"
import test from "node:test"
import { normalizeClientMessage } from "../src/data/messages/message-normalizer.ts"
import { preserveNewerMessageState } from "../src/domain/messages/message-reactions.ts"

for (const platform of ["Android", "iOS"]) {
  test(platform + " preserves generic content versions and accepts independent reactions and revocation", () => {
    const raw = {
      id: "message", conversation_id: "conversation", seq: 1,
      created_at: "2026-12-01T00:00:00Z", sender: { id: "user", type: "user" },
      content_version: 4, body: { type: "text", content: "new" }, reaction_version: 1, reactions: [],
    }
    const current = normalizeClientMessage(raw)
    const stale = normalizeClientMessage({ ...raw, content_version: 2, body: { type: "text", content: "old" }, reaction_version: 2 })
    const merged = preserveNewerMessageState(current, stale)
    assert.deepEqual(merged.body, current.body)
    assert.equal(merged.contentVersion, 4)
    assert.equal(merged.reactionVersion, 2)
    const revoked = normalizeClientMessage({ ...raw, content_version: 1, revoked_at: "2026-12-01T01:00:00Z" })
    assert.equal(preserveNewerMessageState(merged, revoked).body.type, "revoked")
    assert.equal(preserveNewerMessageState(revoked, current).body.type, "revoked")
    assert.equal(normalizeClientMessage({ ...raw, content_version: undefined }).contentVersion, undefined)
  })
}
