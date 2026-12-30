import {
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  type ReactNode,
} from "react"
import { ClientDataRequestError } from "@/lib/client-data-api"
import { ProjectContext } from "./project-context"
import {
  createClientProject as createClientProjectRequest,
  listClientProjects,
  type ClientProjectDetail,
  type ClientProjectSummary,
} from "@/lib/project-data-api"
export function ProjectProvider({
  children,
  active,
  handleError,
}: {
  children: ReactNode
  active: boolean
  handleError: (error: unknown, message: string) => ClientDataRequestError
}) {
  const [personalProject, setPersonalProject] =
    useState<ClientProjectSummary | null>(null)
  const [projects, setProjects] = useState<ClientProjectSummary[]>([])
  const [projectsError, setProjectsError] =
    useState<ClientDataRequestError | null>(null)
  const [projectsLoading, setProjectsLoading] = useState(true)
  const [projectsLoadingMore, setProjectsLoadingMore] = useState(false)
  const [projectsNextCursor, setProjectsNextCursor] = useState<string | null>(
    null
  )
  const [projectsRefreshing, setProjectsRefreshing] = useState(false)
  // 刷新取代旧分页；账号切换由外层 key 卸载整个列表。
  const generation = useRef<symbol | null>(null)
  const alive = useRef(false)
  const paging = useRef(false)
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      generation.current = null
    }
  }, [])
  const refreshProjects = useCallback(async () => {
    if (!alive.current) return
    const request = Symbol()
    generation.current = request
    const isCurrent = () => request === generation.current
    paging.current = false
    setProjectsLoadingMore(false)
    const isInitialLoad = personalProject === null && projects.length === 0
    setProjectsError(null)
    setProjectsLoading(isInitialLoad)
    setProjectsRefreshing(!isInitialLoad)

    try {
      const page = await listClientProjects({ limit: 100 })
      if (!isCurrent()) return
      setPersonalProject(page.personalProject)
      setProjects(page.projects)
      setProjectsNextCursor(page.nextCursor)
    } catch (error) {
      if (!isCurrent()) return
      const requestError = handleError(error, "加载项目列表失败")
      setProjectsError(requestError)
      throw requestError
    } finally {
      if (isCurrent()) {
        setProjectsLoading(false)
        setProjectsRefreshing(false)
      }
    }
  }, [handleError, personalProject, projects.length])

  const loadMoreProjects = useCallback(async () => {
    if (
      !alive.current ||
      !projectsNextCursor ||
      paging.current ||
      projectsRefreshing ||
      projectsLoading
    ) {
      return
    }

    const request = generation.current
    paging.current = true
    setProjectsLoadingMore(true)
    try {
      const page = await listClientProjects({
        cursor: projectsNextCursor,
        limit: 100,
      })
      if (request !== generation.current) return
      setPersonalProject(page.personalProject)
      setProjects((currentProjects) => {
        const projectById = new Map(
          currentProjects.map((project) => [project.id, project])
        )

        for (const project of page.projects) {
          projectById.set(project.id, project)
        }

        return Array.from(projectById.values())
      })
      setProjectsNextCursor(page.nextCursor)
    } catch (error) {
      if (request === generation.current)
        throw handleError(error, "加载更多项目失败")
    } finally {
      if (request === generation.current) {
        paging.current = false
        setProjectsLoadingMore(false)
      }
    }
  }, [handleError, projectsLoading, projectsRefreshing, projectsNextCursor])

  const createProject = useCallback(
    async (name: string, groupIds: string[] = []) => {
      let project: ClientProjectDetail

      try {
        project = await createClientProjectRequest({ groupIds, name })
      } catch (error) {
        if (!alive.current) throw error
        throw handleError(error, "创建项目失败")
      }

      try {
        if (!alive.current) throw Error()
        await refreshProjects()
      } catch {
        throw new ClientDataRequestError("项目已创建，但刷新项目列表失败")
      }

      return project
    },
    [handleError, refreshProjects]
  )
  const reload = useEffectEvent(() => {
    void refreshProjects().catch(() => undefined)
  })
  useEffect(() => {
    if (!active) return
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) reload()
    })
    function visible() {
      if (document.visibilityState === "visible") reload()
    }
    document.addEventListener("visibilitychange", visible)
    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", visible)
    }
  }, [active])
  const value = useMemo(
    () => ({
      personalProject,
      projects,
      projectsError,
      projectsLoading,
      projectsLoadingMore,
      projectsRefreshing,
      projectsNextCursor,
      refreshProjects,
      loadMoreProjects,
      createProject,
    }),
    [
      personalProject,
      projects,
      projectsError,
      projectsLoading,
      projectsLoadingMore,
      projectsRefreshing,
      projectsNextCursor,
      refreshProjects,
      loadMoreProjects,
      createProject,
    ]
  )
  return (
    <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>
  )
}
