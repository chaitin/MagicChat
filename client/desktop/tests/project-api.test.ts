import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { projectRoute, projectTransport } from "../src/main/business/project-api.ts"
import { isUnconfirmedWrite } from "../src/main/sdk/ipc-writes.ts"

const project = "/projects/" + randomUUID()
const tasks = project + "/tasks"
const task = tasks + "/" + randomUUID()
const group = randomUUID()

test("只允许桌面端已实现的方法、完整路径和所在列表的筛选，拒绝变形或越权请求", () => {
  for (const path of [
    "/projects",
    project,
    project + "/members",
    tasks,
    task,
    task + "/activities",
    "/v2/sync/groups/" + group + "/projects",
  ]) {
    assert.equal(projectRoute({ method: "GET", path }).path, path)
  }
  for (const [method, path] of [
    ["POST", "/projects"],
    ["POST", tasks],
    ["PATCH", task],
    ["POST", task + "/comments"],
    ["PUT", "/conversations/" + group + project],
  ]) {
    assert.equal(projectRoute({ method, path, body: {} }).path, path)
  }
  for (const path of [task, "/conversations/" + group + project]) {
    assert.equal(projectRoute({ method: "DELETE", path }).path, path)
  }
  for (const input of [
    ...[
      "https://example.test/projects",
      "//example.test",
      "/api/client/projects",
      "/auth/logout",
      "/me/deactivation",
      "/v2/sync/state",
      "/conversations/" + group + "/messages",
      project + "/documents",
      "/projects/:id",
      "/projects/bad/tasks",
      tasks + "/",
      tasks + "?x=1",
      tasks + "#x",
      tasks + "/../me",
      tasks + "%2f..",
      tasks + "/%2e%2e",
      task + "/unknown",
    ].map((path) => ({ method: "GET", path })),
    ...[
      {
        query: [
          ["cursor", "a"],
          ["cursor", "b"],
        ],
      },
      { query: [["limit", "101"]] },
      { query: [["token", "x"]] },
      { query: [["cursor", "中".repeat(2000)]] },
      { query: Array(101).fill(["label", "x"]) },
      {
        query: [
          ["keyword", "中".repeat(1300)],
          ["cursor", "中".repeat(1300)],
        ],
      },
      { query: { label: ["a"] } },
      { headers: { Authorization: "x" } },
      { serverUrl: "https://example.test" },
      { upload: {} },
      { body: {} },
    ].map((extra) => ({ method: "GET", path: tasks, ...extra })),
    { method: "GET", path: project + "/members", query: [["label", "其它"]] },
    { method: "POST", path: tasks, query: [], body: {} },
    { method: "post", path: tasks, body: {} },
    { method: "POST", path: "/conversations/" + group + "/messages", body: {} },
    { method: "POST", path: "/auth/logout", body: {} },
    { method: "DELETE", path: project },
    { method: "PATCH", path: project, body: {} },
    { method: "DELETE", path: task, body: {} },
    { method: "POST", path: tasks, body: [] },
  ])
    assert.throws(() => projectRoute(input), { code: "invalid_input" })
})

test("项目写入只派发一次：保留明确拒绝，错误信封、异常整数、无回执均要求先核对", async () => {
  const input = { method: "POST", path: tasks, body: { title: "核对" } } as const
  const replies = [
    JSON.stringify({
      success: false,
      error: { code: "forbidden", message: "不得回传的服务端详情" },
    }),
    '{"success":true,"data":{"items":[{"version":9007199254740993}]}}',
    '{"success":true,"data":[]}',
    "<html>",
    "{}",
  ]
  let count = 0
  const send = projectTransport(async () => {
    const raw = replies[count++]
    if (!raw) throw Object.assign(Error("network"), { code: "network", outcome: "unknown" })
    return raw
  })
  for (const expected of [
    "forbidden",
    "unsafe_integer",
    "bad_response",
    "bad_response",
    "bad_response",
    "network",
  ]) {
    await assert.rejects(send(input), (e: Error & { code: string }) => {
      assert.equal(e.code, expected)
      assert.equal(e.message, expected)
      assert.equal(isUnconfirmedWrite(e), expected !== "forbidden")
      return true
    })
  }
  assert.equal(count, 6)
})
