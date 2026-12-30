import { AuthFailure, isRecord } from "../../shared/auth.ts"
import type {
  CreateProjectInput,
  DesktopProjectList,
  DesktopProjectSummary,
} from "../../shared/account-data"
import type { AvatarDescriptor } from "./avatar-types"
import type { ContactManager } from "./contact-manager"
import { retryNetworkAction } from "./retry.ts"
import { projectReceipt } from "./project-receipt.ts"

export type ProjectClient = {
  get(endpoint: string): Promise<unknown>
  post(endpoint: string, body: Record<string, unknown>): Promise<unknown>
}

export class ProjectCatalog {
  protected readonly client: ProjectClient

  constructor(client: ProjectClient) {
    this.client = client
  }

  async listBindableProjects(): Promise<DesktopProjectSummary[]> {
    return (await this.listProjects()).projects
  }

  async listProjects(onCover?: (id: string, source: string) => void): Promise<DesktopProjectList> {
    const projects: DesktopProjectSummary[] = []
    let personalProject: DesktopProjectSummary | null = null
    const seenCursors = new Set<string>()
    let cursor: string | null = null
    do {
      const data = await this.client.get(
        `/api/client/projects?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      )
      if (
        !isRecord(data) ||
        !Array.isArray(data.projects) ||
        (data.next_cursor !== null &&
          data.next_cursor !== undefined &&
          typeof data.next_cursor !== "string")
      ) {
        throw new AuthFailure("invalid_response", "项目列表响应格式不正确")
      }
      if (!cursor && isRecord(data.personal_project) && data.personal_project.id) {
        personalProject = projectSummary(data.personal_project)
        if (data.personal_project.is_personal !== true) {
          throw new AuthFailure("invalid_response", "个人项目响应格式不正确")
        }
      }
      for (const project of data.projects) {
        const summary = projectSummary(project)
        if (!isRecord(project) || typeof project.is_personal !== "boolean") {
          throw new AuthFailure("invalid_response", "项目列表响应格式不正确")
        }
        if (!project.is_personal) {
          projects.push(summary)
          // 原地址只交给主进程本次快照的收集器，不放入跨窗口的项目摘要。
          if (typeof project.avatar === "string" && project.avatar && project.avatar.length <= 2048)
            onCover?.(summary.id, project.avatar)
        }
      }
      cursor = data.next_cursor ?? null
      if (cursor && (!data.projects.length || seenCursors.has(cursor))) {
        throw new AuthFailure("invalid_response", "项目列表分页格式不正确")
      }
      if (cursor) seenCursors.add(cursor)
    } while (cursor)
    return { personalProject, projects }
  }

  async create(
    input: Pick<CreateProjectInput, "name" | "groupIds">,
  ): Promise<DesktopProjectSummary> {
    const name = typeof input?.name === "string" ? input.name.trim() : ""
    if (!name || [...name].length > 120) {
      throw new AuthFailure("invalid_project_name", "项目名称长度必须为 1 到 120 个字符")
    }
    if (
      !Array.isArray(input.groupIds) ||
      input.groupIds.length > 100 ||
      input.groupIds.some((id) => typeof id !== "string" || !id || id.length > 128)
    ) {
      throw new AuthFailure("invalid_group_ids", "项目最多关联 100 个有效群聊")
    }
    const data = await this.client.post("/api/client/projects", {
      name,
      group_ids: input.groupIds,
    })
    return projectReceipt(() => projectSummary(data))
  }
}

export class ProjectManager extends ProjectCatalog {
  private readonly contacts: ContactManager
  private readonly currentUser: AvatarDescriptor

  constructor(client: ProjectClient, contacts: ContactManager, currentUser: AvatarDescriptor) {
    super(client)
    this.contacts = contacts
    this.currentUser = currentUser
  }

  getAvatarDescriptor(projectId: string): Promise<AvatarDescriptor> {
    return retryNetworkAction(async () => {
      const data = await this.client.get(`/api/client/projects/${encodeURIComponent(projectId)}`)
      if (!isRecord(data) || data.id !== projectId) {
        throw new AuthFailure("invalid_response", "项目头像响应格式不正确")
      }
      const personalAvatar =
        data.is_personal === true
          ? await this.contacts
              .refreshAvatarDescriptor("user", this.currentUser.id)
              .catch(() => this.currentUser)
          : undefined
      return {
        type: "project",
        id: projectId,
        name: optionalString(data.name, 256),
        avatarUrl: personalAvatar?.avatarUrl ?? optionalString(data.avatar, 4_096),
      }
    })
  }
}

function projectSummary(value: unknown): DesktopProjectSummary {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    value.id.length > 128 ||
    typeof value.name !== "string" ||
    !value.name ||
    value.name.length > 256
  ) {
    throw new AuthFailure("invalid_response", "项目列表响应格式不正确")
  }
  return {
    id: value.id,
    name: value.name,
    description: typeof value.description === "string" ? value.description : "",
  }
}

function optionalString(value: unknown, maximum: number): string {
  return typeof value === "string" && value.length <= maximum ? value : ""
}
