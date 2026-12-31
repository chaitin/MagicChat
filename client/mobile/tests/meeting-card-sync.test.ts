import assert from "node:assert/strict";
import test from "node:test";
import { fixture, group, message } from "../../sdk/tests/fixture.mjs";
import { normalizeClientMessage } from "../src/data/messages/message-normalizer.ts";

// Exercise the shared SDK's real SQLite/event cursor instead of the removed
// React Query cache and application-owned message synchronization engine.
for (const mode of [
  "replay",
  "late-page",
  "offline",
  "presentation",
  "cursor-reload",
  "unloaded-replay",
]) {
  test("mobile meeting cards remain ended through " + mode, async (t) => {
    const state = group({ last_message_seq: 3, last_event_seq: 0 });
    const rows = [1, 2, 3].map((seq) => message(state.id, seq));
    const sid = "22222222-2222-4222-8222-222222222222";
    const started = {
      type: "card",
      title: "视频会议",
      description: "已发起",
      url: "/meetings/" + sid,
      rtc: {
        session_id: sid,
        purpose: "meeting_started",
        version: 1,
        kind: "meeting",
        media_mode: "video",
      },
    };
    rows[1].body = started;
    rows[1].content_version = 1;
    const eventPositions: number[] = [];
    const f = await fixture(t, ({ path, body }: any) => {
      if (path.endsWith("state")) return { conversations: [state] };
      const task = body?.conversations?.[0];
      if (!task) return {};
      if (path.endsWith("events")) {
        eventPositions.push(task.after_seq);
        return {
          conversations: [
            {
              id: state.id,
              events: [
                {
                  seq: 1,
                  type: "message.updated",
                  message_id: rows[1].id,
                  message_seq: 2,
                  revision: 2,
                },
              ],
              next_seq: 1,
              through_seq: 1,
            },
          ],
        };
      }
      const selected = rows.filter((row) =>
        task.seqs
          ? task.seqs.includes(row.seq)
          : row.seq > (task.after_seq ?? 0) &&
            row.seq < (task.before_seq ?? Infinity) &&
            row.seq <= (task.through_seq ?? Infinity),
      );
      return {
        conversations: [
          {
            id: task.id,
            messages: selected.slice(-(task.limit ?? 100)),
            page: {
              has_more_before: false,
              through_seq: task.through_seq,
              next_seq: task.through_seq,
            },
          },
        ],
      };
    });
    let client = await f.start();
    const query = { conversationId: state.id };
    const initial =
      mode === "unloaded-replay" ? null : await client.messages.list(query);
    const original = initial?.messages[1];
    rows[1].body = {
      ...started,
      description: "已结束",
      rtc: {
        ...started.rtc,
        purpose: "session_ended",
        version: 2,
        duration_seconds: 125,
      },
    };
    rows[1].content_version = 2;
    state.last_event_seq = 1;
    assert.deepEqual((await client.sync()).failed, []);
    const previousReads = f.requests.filter((request: any) =>
      request.path.endsWith("/messages"),
    ).length;
    const history = await client.messages.list(query);
    const updated = history.messages[1];
    assert.deepEqual(
      history.messages.map((row: any) => row.seq),
      [1, 2, 3],
    );
    if (original) {
      assert.equal(updated.id, original.id);
      assert.equal(updated.seq, original.seq);
      assert.equal(updated.localId, original.localId);
    } else {
      assert.ok(
        f.requests.filter((request: any) => request.path.endsWith("/messages"))
          .length > previousReads,
        "an event snapshot must not mark an unread history window as loaded",
      );
    }
    assert.equal(updated.body.rtc.purpose, "session_ended");
    assert.equal(
      (await client.conversations.get(state.id)).last_message_seq,
      3,
    );
    if (mode === "presentation") {
      const visible = normalizeClientMessage(updated, updated.parsedBody);
      assert.equal(visible.body.type, "card");
      assert.equal(visible.body.rtc.purpose, "session_ended");
    }
    if (mode === "late-page") {
      rows[1].body = started;
      rows[1].content_version = 1;
      const late = await client.messages.list({ ...query, refresh: true });
      assert.equal(late.messages[1].body.rtc.version, 2);
    }
    await client.close();
    client = await f.start(false);
    const offline = await client.messages.list(query);
    assert.equal(offline.messages[1].body.rtc.purpose, "session_ended");
    assert.equal(offline.messages[1].body.rtc.duration_seconds, 125);
    if (mode === "cursor-reload") {
      const before = eventPositions.length;
      await client.close();
      client = await f.start();
      await client.sync();
      assert.equal(
        eventPositions.length,
        before,
        "a committed event cursor must not replay old updates",
      );
    }
  });
}
