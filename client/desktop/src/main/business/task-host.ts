import {
  BrowserWindow,
  ipcMain,
  session,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ACCOUNT_DATA_CHANNELS as data, type AccountDataBridge } from "../../shared/account-data"
import { AuthFailure } from "../../shared/auth"
import { OFFICE, type OfficeInput } from "../../shared/sdk-office"
import { TASK_WINDOW_CHANNELS as channels, type TaskWindowContext } from "../../shared/task-window"
import { TaskWindows } from "../task-windows"
import {
  assertTaskWindowAccountRequest,
  parseTaskWindowChange,
  parseTaskWindowOpenInput,
} from "../task-window-policy"
import { sendToRenderer } from "../renderer-messages"
import type { Accounts, OfficeContext, Register } from "../sdk/office-host"
import { projectTransport } from "./project-api"
import { createProjects, taskFiles } from "./projects"
import { accountFailure } from "../sdk/owner"
import { isWrite, isUnconfirmedWrite, type WriteBarrier } from "../sdk/ipc-writes"
import { forbidden, invalid } from "../sdk/directory"

type Input<K extends keyof AccountDataBridge> = Parameters<AccountDataBridge[K]>[0]
type ProjectService = ReturnType<typeof createProjects>
export async function installProjects(
  controller: Accounts,
  main: () => BrowserWindow | null,
  page: string,
  trusted: (e: IpcMainInvokeEvent) => BrowserWindow,
  handle: Register,
  get: (targetId: string) => OfficeContext,
  barrier: WriteBarrier,
  developmentUrl?: string,
) {
  const isolated = session.fromPartition("sdk-tasks-" + randomUUID(), { cache: false })
  isolated.setPermissionRequestHandler((_wc, _type, cb) => cb(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on("will-download", (event) => event.preventDefault())
  let zoom = (await controller.getAppSettings()).contentZoom
  const windows = new TaskWindows(
    join(__dirname, "../preload/index.cjs"),
    page,
    developmentUrl,
    main,
    () => zoom,
    "",
    (change) => sendToRenderer(main()?.webContents, channels.changed, change),
    isolated,
  )
  const url =
    (developmentUrl ? new URL(developmentUrl).href : pathToFileURL(page).href) + "#/task-window"
  const contexts = new WeakMap<AbortSignal, ProjectService>()
  let catalog: ProjectService | undefined
  const images = new WeakMap<WebContents, ReturnType<typeof taskFiles>>()
  const saving = new WeakSet<WebContents>()
  const created = new WeakSet<WebContents>()
  const deleted = new WeakSet<WebContents>()
  function service(id: string) {
    const context = get(id),
      signal = context.session.signal
    let value = contexts.get(signal)
    if (!value) {
      const { client, check } = context.session
      const dispatch = projectTransport(async (input) => {
        check()
        const raw = await controller.requestApplicationJSON(
          client,
          input,
          input.method === "GET" ? signal : undefined,
        )
        check()
        return raw
      })
      value = createProjects(
        { ...context, dispatch },
        controller.resources,
        (projectId, taskId, reason) => {
          const change = { targetId: id, projectId }
          if (taskId) {
            // 同一任务只有一个详情窗。主动删除时保留发送方接收回执，由原页面自行关窗。
            if (reason !== "deleted") windows.closeTask({ ...change, taskId })
            windows.notifyProjectChanged(change)
          } else {
            windows.closeProject(change)
            sendToRenderer(main()?.webContents, channels.changed, { ...change, removed: true })
          }
        },
      )
      contexts.set(signal, value)
      signal.addEventListener(
        "abort",
        () => {
          if (catalog === value) catalog = undefined
          windows.closeAll()
        },
        { once: true },
      )
    }
    return { context, p: value }
  }
  function owns(e: IpcMainInvokeEvent) {
    return (
      windows.ownsSender(e.sender) &&
      e.senderFrame === e.sender.mainFrame &&
      e.senderFrame.url === url &&
      e.sender.session === isolated
    )
  }
  function contextFor(e: IpcMainInvokeEvent) {
    if (!owns(e)) throw forbidden()
    const ctx = windows.getContext(e.sender)
    service(ctx.targetId).p.known(ctx.projectId)
    return ctx
  }
  function files(wc: WebContents) {
    let value = images.get(wc)
    if (!value) {
      value = taskFiles()
      images.set(wc, value)
    }
    return value
  }
  handle(data.listProjects, async (raw) => {
    const { p } = service(raw as string)
    catalog = p
    return p.list()
  })
  handle(OFFICE.projectCover, async (raw) => {
    const input = raw as OfficeInput<"projectCover">
    return service(input.targetId).p.projectCover(input)
  })
  handle(OFFICE.cancelCover, async (raw) => {
    const input = raw as OfficeInput<"cancelCover">
    return service(input.targetId).p.cancelCover(input)
  })
  handle(data.createProject, async (raw) => {
    const input = raw as Input<"createProject">
    return service(input.targetId).p.create(input)
  })
  handle(OFFICE.linked, async (raw) => {
    const input = raw as OfficeInput<"linked">
    const { p, context } = service(input.targetId)
    const result = await p.linked(input)
    context.session.check()
    return result
  })
  handle(OFFICE.bind, async (raw) => {
    const input = raw as OfficeInput<"bind">
    return service(input.targetId).p.bind(input)
  })
  ipcMain.handle(channels.initialize, (e) => {
    contextFor(e)
    return windows.initialize(e.sender)
  })
  ipcMain.handle(channels.getTheme, async (e) => {
    contextFor(e)
    return (await controller.getAppSettings()).theme
  })
  ipcMain.handle(channels.notifyChanged, (e, raw) => {
    if (owns(e)) {
      if (deleted.has(e.sender)) return // 删除回执已触发刷新，不能再次广播。
      contextFor(e)
      windows.notifyChanged(e.sender)
      return
    }
    trusted(e)
    const change = parseTaskWindowChange(raw)
    service(change.targetId).p.known(change.projectId)
    windows.notifyProjectChanged(change, e.sender)
  })
  ipcMain.handle(channels.editText, (e, command: unknown) => {
    contextFor(e)
    if (command !== "copy" && command !== "paste" && command !== "delete" && command !== "cut")
      throw invalid()
    e.sender[command]()
    return { ok: true, data: null }
  })
  type Scope = {
    p: ProjectService
    context: OfficeContext
    window?: TaskWindowContext
    sender: WebContents
    images: ReturnType<typeof taskFiles>
    verify: () => void
  }
  const writes = new Set<string>([
    data.updateProjectTask,
    data.createProjectTask,
    data.deleteProjectTask,
    data.addProjectTaskComment,
    data.sendRichMessage,
  ])
  const mainAllowed = new Set<string>([
    channels.open,
    data.listProjectTasks,
    data.updateProjectTask,
    data.listProjectTaskAssignees,
    data.resolveUserNames,
  ])
  const detailOnly = new Set<string>([
    data.sendRichMessage,
    data.openContactConversation,
    data.listConversations,
    data.getContacts,
  ])
  function route<T>(channel: string, action: (scope: Scope, raw: unknown) => Promise<T>) {
    ipcMain.handle(channel, async (e, raw) => {
      let lock = false,
        ctx: TaskWindowContext | undefined
      try {
        if (owns(e)) {
          if (deleted.has(e.sender)) throw forbidden()
          ctx = contextFor(e)
          assertTaskWindowAccountRequest(ctx, channel, raw)
          if (ctx.view === "project" && !mainAllowed.has(channel)) throw forbidden()
          if (!ctx.taskId && detailOnly.has(channel)) throw forbidden()
        } else {
          trusted(e)
          if (!mainAllowed.has(channel)) throw forbidden()
        }
        const id = typeof raw === "string" ? raw : raw?.targetId
        const { context, p } = service(id)
        if (!ctx && channel === channels.open && raw?.cardSource) {
          const { projectId, taskId } = parseTaskWindowOpenInput(raw)
          if (!taskId || raw.cardSource.targetId !== id) throw invalid()
          const visible = controller.reader(id).taskCard(raw.cardSource, projectId, taskId)
          await p.prepareTaskCard(id, projectId, taskId, () => {
            trusted(e)
            visible()
          })
          catalog = p
        }
        if (raw?.projectId) p.known(raw.projectId)
        const verify = raw?.taskId ? p.allowed(raw.projectId, raw.taskId) : context.session.check
        if (writes.has(channel)) {
          if (saving.has(e.sender)) throw new AuthFailure("busy", "该窗口已有提交正在进行")
          saving.add(e.sender)
          lock = true
        }
        const value = await barrier.run(channel, raw, () =>
          action(
            { context, p, window: ctx, sender: e.sender, images: files(e.sender), verify },
            raw,
          ),
        )
        if (channel === data.deleteProjectTask) {
          // 删除已撤销原任务授权，不能用已失效的授权否决本次成功回执。
          context.session.check()
          deleted.add(e.sender)
          images.delete(e.sender)
        } else verify()
        if (ctx) {
          if (contextFor(e) !== ctx) throw forbidden()
        } else trusted(e)
        return { ok: true, data: value }
      } catch (error) {
        const { code, message } = accountFailure(error, isWrite(channel, raw))
        return { ok: false, error: { code, message } }
      } finally {
        if (lock) saving.delete(e.sender)
      }
    })
  }
  route(channels.open, async ({ p }, raw) => {
    const input = parseTaskWindowOpenInput(raw)
    const project = p.known(input.projectId)
    if (input.taskId) p.allowed(input.projectId, input.taskId)
    await windows.open({
      targetId: input.targetId,
      projectId: input.projectId,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.view ? { view: input.view, projectName: project.name } : {}),
    })
    return null
  })
  route(data.listProjectTasks, async ({ p }, raw) => {
    const input = raw as Input<"listProjectTasks">
    p.known(input.projectId)
    const result = await p.tasks.list(input)
    result.items.forEach(p.remember)
    return result
  })
  route(data.getProjectTask, async ({ p, images, verify }, raw) => {
    const task = await images.readTask(() => p.tasks.get(raw as Input<"getProjectTask">))
    // HTTP 已返回后仍可能在补全姓名，写回窗口授权前再次核对。
    verify()
    return p.remember(task)
  })
  route(data.createProjectTask, async ({ p, images, sender }, raw) => {
    const input = raw as Input<"createProjectTask">
    images.check(input.description)
    if (created.has(sender))
      throw new AuthFailure("unconfirmed", "该窗口已有创建记录，请返回项目核对")
    created.add(sender)
    try {
      return p.remember(await p.tasks.create(input))
    } catch (error) {
      if (
        ((error as { outcome?: string })?.outcome && !isUnconfirmedWrite(error)) ||
        (error instanceof AuthFailure && error.code === "invalid_input")
      )
        created.delete(sender)
      throw error
    }
  })
  route(data.updateProjectTask, async ({ p, images, window, verify }, raw) => {
    const input = raw as Input<"updateProjectTask">
    p.allowed(input.projectId, input.taskId)
    if (
      !window?.taskId &&
      Object.keys(input).some(
        (k) => !["targetId", "projectId", "taskId", "status", "priority"].includes(k),
      )
    )
      throw forbidden()
    images.check(input.description)
    const saved = await p.tasks.update(input)
    verify()
    p.remember(saved)
    if (window?.taskId) images.remember(saved.description)
    return saved
  })
  route(data.deleteProjectTask, ({ p }, raw) => p.tasks.delete(raw as Input<"deleteProjectTask">))
  route(data.listProjectMembers, ({ p }, raw) =>
    p.tasks.listMembers(raw as Input<"listProjectMembers">),
  )
  route(data.listProjectTaskAssignees, ({ p }, raw) => {
    const input = raw as Input<"listProjectTaskAssignees">
    p.known(input.projectId)
    return p.tasks.listAssignees(input)
  })
  route(data.resolveUserNames, ({ p }, raw) => p.names((raw as Input<"resolveUserNames">).userIds))
  route(data.listProjectTaskActivities, async ({ p, images }, raw) => {
    const input = raw as Input<"listProjectTaskActivities">
    return images.activities(input, () => p.tasks.listActivities(input))
  })
  route(data.addProjectTaskComment, ({ p, images }, raw) => {
    const input = raw as Input<"addProjectTaskComment">
    images.check(input.content)
    return p.tasks.addComment(input)
  })
  route(data.uploadProjectTaskImage, async ({ p, images }, raw) => {
    const value = await p.tasks.uploadImage(raw as Input<"uploadProjectTaskImage">)
    images.uploaded(value.fileId)
    return value
  })
  route(data.readProjectTaskImage, ({ p, images }, raw) =>
    p.image(raw as Input<"readProjectTaskImage">, images),
  )
  route(data.listConversations, ({ context }) => context.directory.conversations())
  route(data.getContacts, async ({ context }) => {
    const directory = await context.directory.directory(true)
    return { users: directory.users, groups: [], apps: [] }
  })
  route(data.openContactConversation, async ({ context }, raw) => {
    const input = raw as Input<"openContactConversation">
    const result = await context.directory.open(input)
    const room = (await context.directory.conversations()).find((r) => r.id === result.id)
    if (!room) throw new AuthFailure("unconfirmed", "会话已创建，请完成同步后再选择")
    return room
  })
  route(data.sendRichMessage, ({ p, window }, raw) => {
    if (!window?.taskId) throw forbidden()
    return p.share(
      window.projectId,
      window.taskId,
      (raw as Input<"sendRichMessage">).conversationId,
      window.targetId,
    )
  })
  return {
    owns,
    close() {
      catalog?.closeCovers()
      catalog = undefined
      windows.closeAll()
    },
    theme: windows.notifyThemeChanged.bind(windows),
    zoom(value: typeof zoom) {
      zoom = value
      windows.setZoom(value)
    },
  }
}
