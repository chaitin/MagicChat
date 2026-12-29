import { randomUUID } from "node:crypto"
import { readProjectCover } from "./project-cover.ts"
import type { ProjectRequest, ProjectDispatch } from "./project-api.ts"
import { AuthFailure, isRecord } from "../../shared/auth.ts"
import type {
  DesktopProjectSummary,
  ReadProjectTaskImageInput,
  CreateProjectInput,
  DesktopProjectTask,
  ListProjectTaskActivitiesInput,
  ProjectPage,
  ProjectTaskActivity,
} from "../../shared/account-data.ts"
import { MAX_TASK_IMAGE_BYTES, TASK_IMAGE_CONTENT_TYPES } from "../../shared/task-image.ts"
import type { OfficeInput } from "../../shared/sdk-office.ts"
import { ProjectCatalog } from "../account/project-manager.ts"
import { projectReceipt } from "../account/project-receipt.ts"
import { ProjectTaskManager } from "../account/project-task-manager.ts"
import { detectAvatarContentType } from "../account/avatar-content-type.ts"
import {
  invalid,
  forbidden,
  uuid,
  withUpload,
  readImage,
  type OfficeSession,
} from "../sdk/directory.ts"
import type { OfficeContext } from "../sdk/office-host.ts"
import { isUnconfirmedWrite } from "../sdk/ipc-writes.ts"

// 仅适配项目管理器生成的端点；没有把 method、path 或通用请求函数暴露给 IPC。
export function projectPort(
  { client, signal, check }: OfficeSession,
  request: (input: ProjectRequest) => Promise<unknown>,
): ConstructorParameters<typeof ProjectTaskManager>[0] {
  function split(endpoint: string, read = false) {
    check()
    const [path, params] = endpoint.split("?")
    if (
      !/^[/]api[/]client[/]projects(?:[/]|$)/.test(path) ||
      endpoint.includes("#") ||
      (params !== undefined &&
        (!read || !params || endpoint.indexOf("?") !== endpoint.lastIndexOf("?")))
    )
      throw forbidden()
    return {
      path: path.slice("/api/client".length),
      ...(params && { query: [...new URLSearchParams(params)] }),
    }
  }
  return {
    get: (endpoint) => request({ method: "GET", ...split(endpoint, true) }),
    async post(endpoint, body) {
      check()
      if (endpoint === "/api/client/users/resolve") {
        if (!Array.isArray(body.user_ids) || body.user_ids.length > 100) throw invalid()
        const people = await client.contacts.getUsers(body.user_ids.map(uuid), { signal })
        return { users: people.filter(Boolean) }
      }
      return request({ method: "POST", path: split(endpoint).path, body })
    },
    patch: (endpoint, body) => request({ method: "PATCH", path: split(endpoint).path, body }),
    delete: (endpoint) => request({ method: "DELETE", path: split(endpoint).path }),
    async postFile(endpoint, _fields, file) {
      if (endpoint !== "/api/client/temporary-files" || !("bytes" in file)) throw forbidden()
      return withUpload(file.bytes, async (source) => {
        check()
        const saved = await client.attachments.upload({
          source,
          name: file.name,
          contentType: file.contentType,
        })
        const id = projectReceipt(() => uuid(saved?.fileId))
        return { file: { id, size_bytes: saved.sizeBytes } }
      })
    },
  }
}
export function taskFiles() {
  const recent = new Set<string>()
  let described = new Set<string>()
  let order = 0,
    latest = 0,
    revision = 0
  type PageRef = Pick<ListProjectTaskActivitiesInput, "cursor" | "limit">
  const pages = new Map<string, { refs: Set<string>; query: PageRef }>()
  function references(text: string) {
    return [...text.matchAll(/!\[(?:[^\]\\]|\\.)*\]\(attachment:([a-zA-Z0-9_-]{1,128})\)/g)].map(
      (m) => m[1],
    )
  }
  function remember(text: string, stamp = ++order) {
    // 同一窗口可能并发读取多张图片；较早的详情响应不能把已删除的引用重新加回来。
    if (stamp < latest) return
    latest = stamp
    described = new Set(references(text))
    for (const id of described) recent.delete(id)
  }
  function pageFor(id: string) {
    for (const page of pages.values()) if (page.refs.has(id)) return page
  }
  const allowed = (id: string) => recent.has(id) || described.has(id) || !!pageFor(id)
  return {
    uploaded(id: string) {
      recent.add(uuid(id))
    },
    remember,
    async readTask(load: () => Promise<DesktopProjectTask>) {
      const stamp = ++order
      const task = await load()
      remember(task.description, stamp)
      return task
    },
    async activities(query: PageRef, load: () => Promise<ProjectPage<ProjectTaskActivity>>) {
      const stamp = query.cursor ? revision : ++revision
      const page = await load()
      if (stamp !== revision) throw forbidden()
      // 首屏刷新替换全部已呈现动态；翻页只替换相应页。历史变更记录不授予原图权限。
      if (!query.cursor) pages.clear()
      const refs = new Set(
        page.items.flatMap((row) => (row.type === "commented" ? references(row.content) : [])),
      )
      for (const id of refs) recent.delete(id)
      pages.set(query.cursor ?? "", { refs, query: { cursor: query.cursor, limit: query.limit } })
      return page
    },
    async verifyComment(
      id: string,
      load: (query: PageRef) => Promise<ProjectPage<ProjectTaskActivity>>,
    ) {
      if (recent.has(id) || described.has(id)) return
      const source = pageFor(id)
      if (!source) throw forbidden()
      const result = await load(source.query)
      if (
        !result.items.some(
          (row) => row.type === "commented" && references(row.content).includes(id),
        )
      ) {
        source.refs.delete(id)
        throw forbidden()
      }
    },
    check(text: unknown) {
      if (typeof text === "string" && references(text).some((id) => !allowed(id))) throw forbidden()
    },
    assert(id: string) {
      if (!allowed(uuid(id))) throw forbidden()
    },
  }
}
function denied(error: unknown) {
  const code = (error as { code?: string })?.code
  return code === "forbidden" || code === "not_found"
}
export function createProjects(
  ctx: OfficeContext & { dispatch: ProjectDispatch; readCover?: typeof readProjectCover },
  io: Parameters<typeof readImage>[0],
  onLost: (projectId: string, taskId?: string, reason?: "deleted") => void,
) {
  const { client, signal, check } = ctx.session
  const { dispatch, readCover = readProjectCover } = ctx
  const port = projectPort(ctx.session, request)
  const catalog = new ProjectCatalog(port)
  const tasks = new ProjectTaskManager(port)
  // 正常刷新只更新成员。撤权时删除授权对象，同一 ID 被再次授予也不会复用旧对象。
  type TaskGrant = { people: string[] }
  type Grant = { summary: DesktopProjectSummary; tasks: Map<string, TaskGrant>; revision: number }
  const projects = new Map<string, Grant>()
  type Cover = {
    projectId: string
    source?: string
    reading?: { id: string; controller: AbortController }
  }
  const covers = new Map<string, Cover>()
  let listRevision = 0
  let personal = ""
  function grant(id: string) {
    check()
    const item = projects.get(uuid(id))
    if (!item) throw forbidden()
    return item
  }
  const known = (id: string) => grant(id).summary
  function dropCover(key?: string) {
    if (!key) return
    covers.get(key)?.reading?.controller.abort()
    covers.delete(key)
  }
  function closeCovers() {
    listRevision++
    for (const key of covers.keys()) dropCover(key)
  }
  signal.addEventListener("abort", closeCovers, { once: true })
  async function projectCover({ key, requestId }: OfficeInput<"projectCover">) {
    const cover = covers.get(uuid(key))
    if (!cover || known(cover.projectId).coverKey !== key) throw forbidden()
    const reading = { id: uuid(requestId), controller: new AbortController() }
    cover.reading?.controller.abort()
    cover.reading = reading
    const stop = AbortSignal.any([signal, reading.controller.signal])
    try {
      let result: string | null = null
      if (cover.projectId === personal) {
        const handle = await client.avatars.acquire("user", ctx.session.userId, { signal: stop })
        if (handle) result = await readImage(io, handle, stop, 5 * 1024 * 1024)
      } else if (cover.source) {
        const bytes = await readCover(ctx.session.serverUrl, cover.projectId, cover.source, stop)
        result = "data:image/webp;base64," + bytes.toString("base64")
      }
      check()
      if (stop.aborted || covers.get(key) !== cover || cover.reading !== reading) throw forbidden()
      return result
    } finally {
      if (cover.reading === reading) cover.reading = undefined
    }
  }
  function revoke(id: string) {
    dropCover(projects.get(id)?.summary.coverKey)
    if (!projects.delete(id)) return
    if (personal === id) personal = ""
    onLost(id)
  }
  function revokeTask(access: Grant, taskId: string, reason?: "deleted") {
    // 仅在确认删除或失权时推进版本；某一次筛选或分页缺少任务并不代表失权。
    if (!access.tasks.delete(taskId) && reason !== "deleted") return
    access.revision++
    onLost(access.summary.id, taskId, reason)
  }
  async function missing(path: string) {
    try {
      await dispatch({ method: "GET", path })
      return false
    } catch (error) {
      return denied(error)
    }
  }
  // 只有项目业务接口的拒绝才触发复核。附件、资料和分享目标的错误不能撤销项目权限。
  async function request(input: ProjectRequest) {
    const [, , projectId, resource, id] = input.path.split("/")
    const access = projectId ? grant(projectId) : undefined
    const revision = access?.revision
    const taskId = resource === "tasks" ? id : undefined
    const task = taskId ? access?.tasks.get(taskId) : undefined
    const current = () =>
      !signal.aborted &&
      projects.get(projectId) === access &&
      (!taskId || access?.tasks.get(taskId) === task)
    try {
      const result = await dispatch(input)
      if (
        access &&
        (!current() ||
          (input.method === "GET" && resource === "tasks" && !id && revision !== access.revision))
      )
        throw forbidden()
      // 项目、任务和评论的创建回执都应包含可用的新 ID。不要将返回值问题误报为输入错误。
      if (input.method === "POST") projectReceipt(() => uuid(result.id))
      if (access && taskId && input.method === "DELETE" && result.task_id === taskId) {
        revokeTask(access, taskId, "deleted")
      }
      return result
    } catch (error) {
      if (!access || !current() || error instanceof AuthFailure || !denied(error)) throw error
      const base = "/projects/" + projectId
      // 任务不存在、无权编辑等均不代表失去项目。仅用读取确认权限，绝不重放原写入。
      if (await missing(base)) {
        if (current()) {
          listRevision++
          revoke(projectId)
        }
      } else if (taskId && current()) {
        const detail = base + "/tasks/" + taskId
        if ((input.method === "GET" && input.path === detail) || (await missing(detail))) {
          if (current()) revokeTask(access, taskId)
        }
      }
      throw error
    }
  }
  function allowed(id: string, taskId: string) {
    const task = grant(id).tasks.get(uuid(taskId))
    if (!task) throw forbidden()
    return () => {
      if (grant(id).tasks.get(taskId) !== task) throw forbidden()
    }
  }
  function remember(t: DesktopProjectTask) {
    const tasks = grant(t.projectId).tasks
    const task = tasks.get(uuid(t.id))
    const people = t.assignee ? [t.creator.id, t.assignee.id] : [t.creator.id]
    if (task) task.people = people
    else tasks.set(t.id, { people })
    return t
  }
  async function canBind(groupId: string) {
    const group = await ctx.directory.group(uuid(groupId), true)
    if (!group.role || group.role === "member") throw forbidden()
    check()
  }
  async function assertImageAccess(
    input: ReadProjectTaskImageInput,
    files: ReturnType<typeof taskFiles>,
  ) {
    known(input.projectId)
    if (input.taskId) {
      allowed(input.projectId, input.taskId)
      const target = { targetId: input.targetId, projectId: input.projectId, taskId: input.taskId }
      await files.readTask(() => tasks.get(target))
      await files.verifyComment(input.fileId, (query) =>
        tasks.listActivities({ ...target, ...query }),
      )
    } else await tasks.list({ targetId: input.targetId, projectId: input.projectId, limit: 1 })
    check()
  }
  return {
    tasks,
    known,
    projectCover,
    closeCovers,
    cancelCover({ key, requestId }: OfficeInput<"cancelCover">) {
      check()
      const reading = covers.get(uuid(key))?.reading
      if (reading && reading.id === uuid(requestId)) reading.controller.abort()
      return null
    },
    allowed,
    remember,
    async prepareTaskCard(targetId: string, projectId: string, taskId: string, verify: () => void) {
      // 冷启动可能还没打开过项目页。卡片只允许发起核验，权限仍来自项目列表和任务详情。
      verify()
      if (!projects.has(uuid(projectId))) await this.list()
      verify()
      const access = grant(projectId)
      const revision = access.revision
      const task = await tasks.get({ targetId, projectId, taskId: uuid(taskId) })
      verify()
      if (access !== grant(projectId) || revision !== access.revision) throw forbidden()
      remember(task)
    },
    async list() {
      const revision = ++listRevision
      const sources = new Map<string, string>()
      const list = await catalog.listProjects((id, source) => sources.set(id, source))
      check()
      if (revision !== listRevision) throw new AuthFailure("cancelled", "项目列表已更新")
      const all = list.personalProject ? [...list.projects, list.personalProject] : list.projects
      // 先校验完整分页快照，失败或迟到的刷新都不能关闭有效窗口或恢复已撤销的权限。
      const next = new Map(all.map((project) => [uuid(project.id), project]))
      if (next.size !== all.length) throw invalid()
      personal = list.personalProject?.id ?? ""
      for (const id of projects.keys()) if (!next.has(id)) revoke(id)
      for (const [id, summary] of next) {
        const access = projects.get(id)
        dropCover(access?.summary.coverKey)
        if (id === personal || sources.has(id)) {
          summary.coverKey = randomUUID()
          covers.set(summary.coverKey, { projectId: id, source: sources.get(id) })
        }
        if (access) access.summary = summary
        else projects.set(id, { summary, tasks: new Map(), revision: 0 })
      }
      return list
    },
    async create(input: CreateProjectInput) {
      if (!Array.isArray(input.groupIds) || input.groupIds.length > 100) throw invalid()
      for (const id of input.groupIds) ctx.directory.assertVisible({ id, type: "group" })
      const project = await catalog.create(input)
      check()
      listRevision++
      dropCover(projects.get(project.id)?.summary.coverKey)
      projects.set(uuid(project.id), { summary: project, tasks: new Map(), revision: 0 })
      return project
    },
    async linked({ groupId }: OfficeInput<"linked">) {
      await canBind(groupId)
      const data = await dispatch({
        method: "GET",
        path: "/v2/sync/groups/" + groupId + "/projects",
      })
      if (!Array.isArray(data.projects)) throw invalid()
      return data.projects.flatMap((p) =>
        isRecord(p) && typeof p.id === "string" && projects.has(p.id) ? [known(p.id)] : [],
      )
    },
    async bind({ groupId, projectId, bind }: OfficeInput<"bind">) {
      if (typeof bind !== "boolean" || projectId === personal) throw forbidden()
      await canBind(groupId)
      known(projectId)
      const path = "/conversations/" + groupId + "/projects/" + projectId
      await dispatch(bind ? { method: "PUT", path, body: {} } : { method: "DELETE", path })
      return { id: projectId, syncPending: false }
    },
    async names(ids: string[]) {
      if (!Array.isArray(ids) || ids.length > 100) throw forbidden()
      function verify() {
        const remaining = new Set(ids.map(uuid))
        for (const project of projects.values())
          for (const { people } of project.tasks.values()) {
            for (const id of people) remaining.delete(id)
            if (!remaining.size) return
          }
        if (remaining.size) throw forbidden()
      }
      verify()
      const rows = await client.contacts.getUsers(ids, { signal })
      verify()
      return rows.flatMap((u) => (u ? [{ id: u.id, name: u.nickname || u.name }] : []))
    },
    async image(input: ReadProjectTaskImageInput, files: ReturnType<typeof taskFiles>) {
      files.assert(input.fileId)
      await assertImageAccess(input, files)
      files.assert(input.fileId)
      const handle = await client.attachments.acquire(input.fileId, { signal })
      let mime: string | undefined
      try {
        if (handle.sizeBytes > MAX_TASK_IMAGE_BYTES) throw invalid()
        const { stream } = await io.openStream(handle, { end: 15, signal })
        const parts: Buffer[] = []
        for await (const part of stream) parts.push(part)
        mime = detectAvatarContentType(Buffer.concat(parts))
        if (!mime || !TASK_IMAGE_CONTENT_TYPES.has(mime)) throw invalid()
      } catch (error) {
        await handle.release().catch(() => {})
        throw error
      }
      const url = await readImage(io, handle, signal, MAX_TASK_IMAGE_BYTES, mime)
      files.assert(input.fileId)
      return { url }
    },
    async share(projectId: string, taskId: string, conversationId: string, targetId: string) {
      const verify = allowed(projectId, taskId)
      await tasks.get({ projectId, taskId, targetId })
      if (!(await ctx.directory.conversations()).some((c) => c.id === uuid(conversationId)))
        throw forbidden()
      verify()
      try {
        await client.messages.send({
          conversationId,
          body: { type: "entity_card", entity_type: "task", entity_id: taskId },
        })
      } catch (error) {
        if (isUnconfirmedWrite(error))
          throw new AuthFailure("unconfirmed", "请先在目标会话核对任务名片，不要重复发送")
        throw error
      }
      return []
    },
  }
}
