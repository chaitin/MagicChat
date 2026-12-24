import { Buffer } from "node:buffer"
import { uid } from "./fixture.mjs"

// 独立的服务端答案，不从待迁移的缓存生成。相同会话号在三个身份下可见范围不同。
export function mockService(target, fault) {
  const { serverId, serverUrl, userId } = target
  const room = uid(100)
  const records = []
  function message(seq, id, type = "text", file) {
    const body = file
      ? { type, file_id: uid(file), size_bytes: 4, name: "样本.bin" }
      : { type, content: "仅来自模拟服务的正文" }
    records.push({
      seq,
      id: uid(id),
      conversation_id: room,
      sender: { id: uid(1), type: "user" },
      created_at: id === 202 ? "2025-12-31T23:59:59Z" : "2026-12-22T00:00:00Z",
      ...(type === "revoked" ? { revoked_at: "2026-12-22T00:01:00Z" } : { body }),
    })
  }
  if (serverId === "mock1" && serverUrl === "https://mock1.invalid" && userId === uid(1)) {
    message(2, 202, "file", 501)
    message(3, 203, "file", 502)
    message(4, 204, "revoked")
    message(5, 205, "video", 503)
    message(6, 206, "video", 503)
    message(7, 207)
  } else if (serverId === "mock1" && serverUrl === "https://mock1.invalid" && userId === uid(2)) {
    message(8, 308)
    message(9, 309)
  } else if (serverId === "mock2" && serverUrl === "https://mock2.invalid" && userId === uid(1)) {
    message(1, 401)
    message(2, 402, "file", 504)
  } else throw Error("模拟身份未获授权")

  const state = {
    id: room,
    type: "group",
    history_visible_from_seq: records[0].seq,
    last_message_seq: records.at(-1).seq,
    last_read_seq: 0,
    last_event_seq: 0,
  }
  const json = (data) => JSON.stringify({ success: true, data })
  const download = serverUrl + "/objects/" + uid(503)
  let issued = false
  let rejected = 0,
    verified = false
  function rejectWrite() {
    rejected++
    throw Error("演练禁止业务写入")
  }
  return {
    records,
    state,
    // 与旧版等长但内容不同，验证新缓存来自授权对象而不是直接搬运旧字节。
    object: Buffer.from("SDK!"),
    async fetchObject(endpoint, options) {
      if (
        !issued ||
        endpoint.href !== download ||
        options.credentials !== "omit" ||
        options.redirect !== "error"
      )
        return rejectWrite()
      return new Response(this.object)
    },
    available(fileId, now) {
      const expiry = new Map([
        [uid(501), "2026-06-29T00:00:00Z"],
        [uid(503), "2027-06-20T00:00:00Z"],
      ])
      return Date.parse(expiry.get(fileId)) > Date.parse(now)
    },
    get rejected() {
      return rejected
    },
    openSocket: () => () => {},
    sendSocket: rejectWrite,
    async request({ path, method, body }) {
      if (method === "GET" && path === "/me") {
        verified = fault !== "identity"
        return json({ user: { id: verified ? userId : uid(99) } })
      }
      if (!verified) return rejectWrite()
      if (method === "POST" && path === "/temporary-files/read-urls") {
        if (
          body.file_ids.length !== 1 ||
          body.file_ids[0] !== uid(503) ||
          !records.some((m) => m.body?.file_id === uid(503))
        )
          return rejectWrite()
        issued = true
        return json({ urls: [{ file_id: uid(503), size_bytes: 4, url: download }] })
      }
      if (method === "POST" && path === "/v2/resolve/users") {
        return json({
          users: body.items.map(({ id }) => ({ id, version: 1, name: "演练用户" })),
          removed: [],
          unchanged: [],
          deferred: [],
        })
      }
      if (method === "GET" && path.startsWith("/v2/sync/state?")) {
        const ids = new URLSearchParams(path.split("?")[1]).get("ids")?.split(",") ?? [room]
        return json({
          conversations: ids.map((id) =>
            id === room ? state : { id, error: { code: "conversation_unavailable" } },
          ),
          has_more: false,
        })
      }
      // 同步页使用 POST，但只读。其他请求（包括发送、已读、注销）全部拒绝。
      if (method === "POST" && path === "/v2/sync/messages") {
        if (fault === "offline") throw Error("模拟断线")
        return json({
          conversations: body.conversations.map((q) => {
            if (q.id !== room) return { id: q.id, error: { code: "conversation_unavailable" } }
            if (q.seqs)
              return {
                id: q.id,
                messages: fault === "lost-reference" ? [] : records.filter((m) => q.seqs.includes(m.seq)),
              }
            const rows = records.filter(
              (m) =>
                m.seq > (q.after_seq ?? 0) &&
                m.seq < (q.before_seq ?? Infinity) &&
                m.seq <= (q.through_seq ?? Infinity),
            )
            const messages = q.after_seq === undefined ? rows.slice(-q.limit) : rows.slice(0, q.limit)
            return {
              id: q.id,
              messages,
              page: {
                has_more_before: messages[0]?.seq > state.history_visible_from_seq,
                next_seq: messages.at(-1)?.seq ?? q.through_seq,
                through_seq: q.through_seq ?? state.last_message_seq,
              },
            }
          }),
        })
      }
      return rejectWrite()
    },
  }
}
