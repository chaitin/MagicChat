import type { ClientProjectPage, ClientProjectSummary } from "@/core/models"
import { ApiRequestError } from "@/data/api-error"

type ProjectSummaryResponse = {
  avatar?: string
  description?: string
  id?: string
  is_personal?: boolean
  name?: string
  updated_at?: string
}

export type ProjectListResponse = {
  next_cursor?: string | null
  personal_project?: ProjectSummaryResponse
  projects?: ProjectSummaryResponse[]
}

export function normalizeProjectPage(data: ProjectListResponse | undefined): ClientProjectPage {
  if (
    !data?.personal_project ||
    !Array.isArray(data.projects) ||
    (data.next_cursor !== null &&
      data.next_cursor !== undefined &&
      typeof data.next_cursor !== "string")
  ) {
    throw new ApiRequestError("项目列表响应格式不正确")
  }
  return {
    nextCursor: data.next_cursor ?? null,
    personalProject: normalizeProjectSummary(data.personal_project),
    projects: data.projects.map(normalizeProjectSummary),
  }
}

export function normalizeProjectSummary(project: ProjectSummaryResponse): ClientProjectSummary {
  if (
    typeof project.id !== "string" ||
    typeof project.name !== "string" ||
    typeof project.updated_at !== "string" ||
    typeof project.is_personal !== "boolean"
  ) {
    throw new ApiRequestError("项目摘要响应格式不正确")
  }
  return {
    avatar: typeof project.avatar === "string" ? project.avatar : "",
    description: typeof project.description === "string" ? project.description : "",
    id: project.id,
    isPersonal: project.is_personal,
    name: project.name,
    updatedAt: project.updated_at,
  }
}
