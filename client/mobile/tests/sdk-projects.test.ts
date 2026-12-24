import { test } from "node:test"
import assert from "node:assert/strict"
import { projectReader, projectDetails, type ProjectsSnapshot } from "../src/features/projects/sdk-projects.ts"

const project = (id: string) => ({
  id,
  name: "项目" + id,
  is_personal: id === "me",
  updated_at: "2026-12-01T00:00:00Z",
})
const page = (ids: string[], next_cursor: string | null = null) => ({
  personal_project: project("me"),
  projects: ids.map(project),
  next_cursor,
})

test("项目列表通过当前 SDK 请求，刷新淘汰旧响应，分页去重、结束和关页后不再追加", async () => {
  const published: ProjectsSnapshot[] = []
  const requests: unknown[] = []
  const first = Promise.withResolvers<unknown>()
  const reader = projectReader(
    {
      async request<T>(query: unknown) {
        requests.push(query)
        if (requests.length === 1) return (await first.promise) as T
        return (requests.length === 2 ? page(["a", "me"], "next") : page(["a", "b"])) as T
      },
    },
    (s) => published.push(s),
  )
  const stale = reader.refresh()
  await reader.refresh()
  first.resolve(page(["old"]))
  await stale
  await reader.more()
  await reader.more()
  reader.close()
  await reader.refresh()
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[2], { method: "GET", path: "/projects", query: { limit: 100, cursor: "next" } })
  assert.deepEqual(
    published.at(-1)?.page?.projects.map((p) => p.id),
    ["a", "b"],
  )
})

test("项目详情校验返回身份和统计字段，取消后不再接受结果", async () => {
  const api = {
    async request<T>() {
      return { ...project("p"), member_count: 1, group_count: 2, task_counts: { done: 2, total: 3 } } as T
    },
  }
  const signal = new AbortController().signal
  assert.equal((await projectDetails(api, "p", signal)).done, 2)
  await assert.rejects(projectDetails(api, "other", signal))
  await assert.rejects(projectDetails(api, "p", AbortSignal.abort()))
})
