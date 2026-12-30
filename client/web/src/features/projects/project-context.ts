import { createContext, useContext } from "react"
import type { ClientDataRequestError } from "@/lib/client-data-api"
import type {
  ClientProjectDetail,
  ClientProjectSummary,
} from "@/lib/project-data-api"
export type ProjectList = {
  personalProject: ClientProjectSummary | null
  projects: ClientProjectSummary[]
  projectsError: ClientDataRequestError | null
  projectsLoading: boolean
  projectsLoadingMore: boolean
  projectsNextCursor: string | null
  projectsRefreshing: boolean
  refreshProjects: () => Promise<void>
  loadMoreProjects: () => Promise<void>
  createProject: (
    name: string,
    groupIds?: string[]
  ) => Promise<ClientProjectDetail>
}
export const ProjectContext = createContext<ProjectList | null>(null)
export function useProjects() {
  const list = useContext(ProjectContext)
  if (!list) throw Error("缺少项目列表上下文")
  return list
}
