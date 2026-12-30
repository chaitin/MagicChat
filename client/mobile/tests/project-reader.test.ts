import { test } from "node:test"
import assert from "node:assert/strict"
import { projectReader, projectDetails, type ProjectsSnapshot } from "../src/data/projects/project-reader.ts"

const success = (data: unknown) => JSON.stringify({ success: true, data })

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

test("业务层按游标读项目，刷新淘汰旧响应，分页去重、结束和关页后不再追加", async () => {
  const published: ProjectsSnapshot[] = []
  const requests: unknown[] = []
  const first = Promise.withResolvers<string>()
  const reader = projectReader(
    async (operation, cursor) => {
      requests.push([operation, cursor])
      if (requests.length === 1) return first.promise
      return success(requests.length === 2 ? page(["a", "me"], "next+&=") : page(["a", "b"]))
    },
    (s) => published.push(s),
  )
  const stale = reader.refresh()
  await reader.refresh()
  first.resolve(success(page(["old"])))
  await stale
  await reader.more()
  await reader.more()
  reader.close()
  await reader.refresh()
  assert.equal(requests.length, 3)
  assert.deepEqual(requests, [["projectList", null], ["projectList", null], ["projectList", "next+&="]])
  assert.deepEqual(
    published.at(-1)?.page?.projects.map((p) => p.id),
    ["a", "b"],
  )
})

test("项目详情校验返回身份和统计字段，取消后不再接受结果", async () => {
  const api = async (operation: string) => {
    assert.equal(operation, "projectDetail")
    return success({ ...project("p"), member_count: 1, group_count: 2, task_counts: { done: 2, total: 3 } })
  }
  const signal = new AbortController().signal
  assert.equal((await projectDetails(api, "p", signal)).done, 2)
  await assert.rejects(projectDetails(api, "other", signal))
  await assert.rejects(projectDetails(api, "p", AbortSignal.abort()))
  await assert.rejects(projectDetails(async () => "<html>", "p", signal), /响应格式/)
  await assert.rejects(projectDetails(async () => success(project("p")), "p", signal), /bad_response/)
})

test("网络错误保留本次列表，服务端撤权时清空；关闭后丢弃迟到的回执", async () => {
  const published: ProjectsSnapshot[] = []
  const late = Promise.withResolvers<string>()
  const replies = [success(page(["a"])), "{}", JSON.stringify({success:false,error:{code:"forbidden"}})]
  const reader = projectReader(async () => replies.shift() ?? late.promise, value => published.push(value))
  await reader.refresh()
  await reader.refresh()
  assert.equal(published.at(-1)?.page?.projects[0].id, "a")
  await reader.refresh()
  assert.equal(published.at(-1)?.page, null)
  const loading = reader.refresh()
  reader.close()
  const length = published.length
  late.resolve(success(page(["old"])))
  await loading
  assert.equal(published.length, length)
})
