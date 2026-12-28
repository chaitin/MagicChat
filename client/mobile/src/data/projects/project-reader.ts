import type { ClientProjectPage, ClientProjectSummary } from "@/core/models"
import {
  normalizeProjectPage,
  normalizeProjectSummary,
  type ProjectListResponse,
} from "@/data/projects/project-normalizer"
import { ApiRequestError } from "@/data/api-error"

type ProjectResponse = Parameters<typeof normalizeProjectSummary>[0] & {
  member_count: number
  group_count: number
  task_counts: { total: number; done: number }
}

export type ProjectRead = (operation: "projectList" | "projectDetail", value: string | null, signal: AbortSignal) => Promise<string>

// HTTP 信封和项目字段由 App 解析。服务端错误只保留分类，不把原始响应写入错误或日志。
async function readData<T>(read: ProjectRead, operation: "projectList" | "projectDetail", value: string | null, signal: AbortSignal) {
  if (signal.aborted) throw Error("cancelled")
  const response = await read(operation, value, signal)
  if (signal.aborted) throw Error("cancelled")
  let payload: { success?: boolean; data?: T; error?: { code?: string } }
  try {
    payload = JSON.parse(response)
  } catch {
    throw new ApiRequestError("项目响应格式不正确")
  }
  if (payload?.success !== true || !payload.data || typeof payload.data !== "object") {
    const code = payload?.error?.code
    throw new ApiRequestError("项目请求失败", { code: typeof code === "string" ? code : "bad_response" })
  }
  return payload.data
}

export type ProjectsSnapshot = { page: ClientProjectPage | null; loading: boolean; failed: boolean }

export function projectReader(read: ProjectRead, publish: (snapshot: ProjectsSnapshot) => void) {
  let page: ClientProjectPage | null = null,
    request: AbortController | undefined,
    closed = false
  const cursors = new Set<string>()
  async function load(more: boolean) {
    if (closed || (more && (request || !page?.nextCursor))) return
    const cursor = more ? page?.nextCursor : null
    request?.abort()
    const controller = new AbortController()
    request = controller
    publish({ page, loading: true, failed: false })
    try {
      const result = await readData<ProjectListResponse>(read, "projectList", cursor ?? null, controller.signal)
      if (controller.signal.aborted) return
      const next = normalizeProjectPage(result)
      if (!cursor) cursors.clear()
      if (cursor) cursors.add(cursor)
      if (next.nextCursor && cursors.has(next.nextCursor)) throw Error("invalid_cursor")
      const projects = new Map<string, ClientProjectSummary>()
      if (cursor && page) for (const project of page.projects) projects.set(project.id, project)
      for (const project of next.projects)
        if (project.id !== next.personalProject.id) projects.set(project.id, project)
      page = { ...next, projects: [...projects.values()] }
      publish({ page, loading: false, failed: false })
    } catch (error) {
      if (controller.signal.aborted) return
      if (["unauthorized", "account_changed", "forbidden"].includes((error as { code?: string })?.code ?? ""))
        page = null
      publish({ page, loading: false, failed: true })
    } finally {
      if (request === controller) request = undefined
    }
  }
  return {
    refresh: () => load(false),
    more: () => load(true),
    close() {
      closed = true
      request?.abort()
    },
  }
}

export async function projectDetails(read: ProjectRead, id: string, signal: AbortSignal) {
  const raw = await readData<ProjectResponse>(read, "projectDetail", id, signal)
  if (
    signal.aborted ||
    raw?.id !== id ||
    ![raw.member_count, raw.group_count, raw.task_counts?.total, raw.task_counts?.done].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error("bad_response")
  return {
    ...normalizeProjectSummary(raw),
    members: raw.member_count,
    groups: raw.group_count,
    tasks: raw.task_counts.total,
    done: raw.task_counts.done,
  }
}
