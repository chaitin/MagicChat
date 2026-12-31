import { useEffect, useState } from "react"
import { FlashIcon, Loading03Icon } from "@hugeicons/core-free-icons"
import type {
  DesktopProjectList,
  DesktopProjectSummary,
  LocalSearchResult,
} from "../../../shared/account-data"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { SidebarSearchHeader } from "@/components/sidebar-search-header"
import type { MentionLabelResolver } from "@/lib/message-mentions"
import { Avatar } from "@/components/ui/avatar"
import { Item, ItemContent, ItemGroup } from "@/components/ui/item"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import { ProjectTasksPage } from "./project-tasks-page"
import { ProjectCover, ProjectBindings } from "./sdk-projects"
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu"

type ProjectsPageProps = {
  targetId: string
  resolvedTheme: "light" | "dark"
  mentionLabelResolver: MentionLabelResolver
  onSelectSearchResult: (result: LocalSearchResult) => void
  onSearchResultCloseAutoFocus: () => void
  onCreateGroup: () => void
  onCreateApp: () => void
  onCreateProject: () => void
  createdProjectId: string | null
}

export function ProjectsPage(props: ProjectsPageProps) {
  return <AccountProjectsPage key={props.targetId} {...props} />
}

function AccountProjectsPage({
  targetId,
  resolvedTheme,
  mentionLabelResolver,
  onSelectSearchResult,
  onSearchResultCloseAutoFocus,
  onCreateGroup,
  onCreateApp,
  onCreateProject,
  createdProjectId,
}: ProjectsPageProps) {
  const [list, setList] = useState<DesktopProjectList | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(createdProjectId)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [refresh, setRefresh] = useState(0)
  const [manage, setManage] = useState("")
  const api = window.desktop?.sdkOffice
  useEffect(() => {
    if (!api) return
    return window.desktop!.taskWindows.onChanged((change) => {
      if (change.targetId !== targetId || !change.removed) return
      setList(
        (last) =>
          last && {
            ...last,
            projects: last.projects.filter((p) => p.id !== change.projectId),
            personalProject:
              last.personalProject?.id === change.projectId ? null : last.personalProject,
          },
      )
      setSelectedId((id) => (id === change.projectId ? null : id))
      setManage((id) => (id === change.projectId ? "" : id))
    })
  }, [api, targetId])

  useEffect(() => {
    if (createdProjectId) setSelectedId(createdProjectId)
  }, [createdProjectId])

  useEffect(() => {
    let disposed = false
    setLoading(true)
    setError("")
    if (!window.desktop) {
      setError("桌面环境不可用")
      setLoading(false)
      return
    }
    void (async () => {
      try {
        const result = await window.desktop!.accountData.listProjects(targetId)
        if (disposed) return
        if (!result.ok) throw new Error(result.error.message)
        const items =
          api && result.data.personalProject
            ? [result.data.personalProject, ...result.data.projects]
            : result.data.projects
        setList({ ...result.data, projects: items })
        setSelectedId((current) =>
          current && items.some((item) => item.id === current) ? current : null,
        )
      } catch (reason) {
        if (!disposed) setError(reason instanceof Error ? reason.message : "读取项目失败")
      } finally {
        if (!disposed) setLoading(false)
      }
    })()
    return () => {
      disposed = true
    }
  }, [targetId, refresh, createdProjectId, api])

  return (
    <section className="grid min-w-0 flex-1 grid-cols-[19rem_minmax(0,1fr)] bg-card">
      <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-sidebar">
        <SidebarSearchHeader
          searchLabel="搜索项目"
          targetId={targetId}
          theme={resolvedTheme}
          mentionLabelResolver={mentionLabelResolver}
          onSelectSearchResult={onSelectSearchResult}
          onSearchResultCloseAutoFocus={onSearchResultCloseAutoFocus}
          onCreateGroup={onCreateGroup}
          onCreateApp={onCreateApp}
          onCreateProject={onCreateProject}
          onRefresh={() => setRefresh((current) => current + 1)}
        />
        <ScrollArea
          type="hover"
          scrollHideDelay={200}
          className="min-h-0 min-w-0 flex-1 overflow-hidden bg-xgui-background-1"
          viewportClassName="overflow-x-hidden [&>div]:block! [&>div]:w-full! [&>div]:min-w-0!"
        >
          <nav className="relative min-h-full" aria-label="项目列表">
            {loading ? (
              <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
                <HugeiconsIcon
                  icon={Loading03Icon}
                  className="size-5 animate-spin"
                  aria-label="正在读取项目"
                />
              </div>
            ) : error ? (
              <div className="flex flex-col items-center gap-2 p-4 text-sm text-muted-foreground">
                <p role="alert">{error}</p>
                <button
                  type="button"
                  className="text-xgui-brand"
                  onClick={() => setRefresh((current) => current + 1)}
                >
                  重试
                </button>
              </div>
            ) : list && list.projects.length > 0 ? (
              <ProjectGroup
                personal={list.personalProject?.id}
                onManage={setManage}
                projects={list.projects}
                selectedId={selectedId}
                targetId={targetId}
                resolvedTheme={resolvedTheme}
                onSelect={setSelectedId}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
                暂无项目
              </div>
            )}
          </nav>
        </ScrollArea>
      </aside>
      {api && manage && list?.projects.some((p) => p.id === manage) && (
        <ProjectBindings
          targetId={targetId}
          projectId={manage}
          api={api}
          close={() => setManage("")}
        />
      )}
      <section className="flex min-h-0 min-w-0 flex-col bg-card" aria-label="项目任务区域">
        {selectedId && list?.projects.some((project) => project.id === selectedId) ? (
          <ProjectTasksPage
            key={selectedId}
            targetId={targetId}
            projectId={selectedId}
            projectName={list?.projects.find((project) => project.id === selectedId)?.name}
            resolvedTheme={resolvedTheme}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-xgui-background-2">
            <span className="flex size-32 items-center justify-center rounded-full bg-xgui-background-1">
              <HugeiconsIcon icon={FlashIcon} className="size-16" aria-hidden />
            </span>
            <p className="text-sm text-muted-foreground">选择一个项目查看任务</p>
          </div>
        )}
      </section>
    </section>
  )
}

function ProjectGroup({
  personal,
  onManage,
  projects,
  selectedId,
  targetId,
  resolvedTheme,
  onSelect,
}: {
  personal?: string
  onManage: (id: string) => void
  projects: DesktopProjectSummary[]
  selectedId: string | null
  targetId: string
  resolvedTheme: "light" | "dark"
  onSelect: (id: string) => void
}) {
  return (
    <section aria-label="项目" className="px-2 py-1">
      <ItemGroup className="has-data-[size=sm]:gap-1">
        {projects.map((project) => {
          const selected = selectedId === project.id
          const api = window.desktop?.sdkOffice
          const item = (
            <Item
              key={project.id}
              asChild
              variant="default"
              size="sm"
              className={cn(
                "flex-nowrap border-transparent text-left hover:bg-foreground/5 hover:text-foreground",
                selected &&
                  "bg-xgui-brand-1 text-sidebar-accent-foreground hover:bg-xgui-brand-1 hover:text-sidebar-accent-foreground",
              )}
            >
              <button
                type="button"
                aria-current={selected ? "page" : undefined}
                onClick={() => onSelect(project.id)}
              >
                <Avatar size="lg" className="shrink-0 rounded-sm after:hidden">
                  {api ? (
                    <ProjectCover
                      api={api}
                      targetId={targetId}
                      project={project}
                      personal={personal === project.id}
                    />
                  ) : (
                    <EntityAvatar
                      targetId={targetId}
                      type="project"
                      id={project.id}
                      theme={resolvedTheme}
                      size={40}
                      label={`${project.name}头像`}
                    />
                  )}
                </Avatar>
                <ItemContent className="w-0 min-w-0">
                  <span className="block truncate text-sm leading-snug font-medium">
                    {project.name}
                  </span>
                  <span className="block truncate text-xs leading-normal text-muted-foreground">
                    {project.description || "暂无描述"}
                  </span>
                </ItemContent>
              </button>
            </Item>
          )
          return api && project.id !== personal ? (
            <ContextMenu key={project.id}>
              <ContextMenuTrigger asChild>{item}</ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onManage(project.id)}>
                  管理关联群聊
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ) : (
            item
          )
        })}
      </ItemGroup>
    </section>
  )
}
