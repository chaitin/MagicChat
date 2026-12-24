import type { ClientProjectPage, ClientProjectSummary } from "@/core/models"
import {
  normalizeProjectPage,
  normalizeProjectSummary,
  type ProjectListResponse,
} from "@/data/projects/project-normalizer"
import type { SDKClient } from "@/adapters/sdk/contracts"

export type ProjectsAPI = Pick<SDKClient, "request">
export type ProjectsSnapshot = { page: ClientProjectPage | null; loading: boolean; failed: boolean }

export function projectReader(client: ProjectsAPI, publish: (snapshot: ProjectsSnapshot) => void) {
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
      const result = await client.request<ProjectListResponse>(
        { path: "/projects", method: "GET", query: { limit: 100, ...(cursor ? { cursor } : {}) } },
        { signal: controller.signal },
      )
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

export async function projectDetails(client: ProjectsAPI, id: string, signal: AbortSignal) {
  const raw = await client.request<
    Parameters<typeof normalizeProjectSummary>[0] & {
      member_count: number
      group_count: number
      task_counts: { total: number; done: number }
    }
  >({ method: "GET", path: "/projects/" + encodeURIComponent(id) }, { signal })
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
