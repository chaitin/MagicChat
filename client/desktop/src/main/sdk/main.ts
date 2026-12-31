import { applicationRequest } from "../../../../integrations/hosts/application"
import { installIntegrations } from "./integrations"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
} from "electron"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { AuthFailure, SDK_ACCOUNT_CHANNELS } from "../../shared/auth"
import {
  DESKTOP_CHANNELS as shellChannels,
  SDK_DESKTOP_STATUS,
  type NotificationSettings,
  JIYING_HOMEPAGE,
  type ThemePreference,
  type ContentZoom,
} from "../../shared/desktop"
import { ACCOUNT_DATA_CHANNELS as data } from "../../shared/account-data"
import {
  READ_CHANNELS,
  type ReadMove,
  type ReadScope,
  type ReadSearch,
  type ReadQuery,
} from "../../shared/sdk-chat"
import { registerAuthIpc } from "../ipc/register-auth-ipc"
import { sdkAccounts } from "./auth"
import { clearLegacyDesktopData } from "./legacy-cleanup"
import { WRITE_CHANNELS, type ChatTarget, type WriteInput } from "../../shared/sdk-compose"
import { randomUUID } from "node:crypto"
import { accountFailure } from "./owner"
import { createWriteBarrier, isWrite } from "./ipc-writes"
import { CHAT_TOOLS, type ToolInput } from "../../shared/sdk-tools"
import { installMedia } from "./media-host"
import { encodeRetryImage } from "../media-preview-image-decoder"
import { desktopHost } from "./desktop-host"
import { installPlatform } from "./platform"
import { MainWindowSizeStore, MIN_MAIN_WINDOW_SIZE } from "../main-window-size"
import { installDirectory } from "./office-host"
import { readImage } from "./directory"
import { installProjects } from "../business/task-host"
import { projectRoute } from "../business/project-api"
import { registerPrivilegedSchemes } from "../protocols/resource-protocols"

declare const __SDK_PRIMARY__: boolean
const primary = __SDK_PRIMARY__
app.setName(primary ? "即应" : "即应 SDK 候选版")
// 验收包内置标记：即使漏传开关也只允许回环，不接触用户的持久账号目录。
const validationPackage = app.isPackaged && existsSync(join(app.getAppPath(), "verify-only.json"))
const isolatedTest =
  validationPackage || (!app.isPackaged && app.commandLine.hasSwitch("sdk-loopback-only"))
const messaging = primary
  ? !(isolatedTest && app.commandLine.hasSwitch("sdk-readonly"))
  : app.commandLine.hasSwitch("sdk-messaging")
const systemServices = primary && !isolatedTest
if (!app.isPackaged && process.platform === "linux" && process.env.WSL_DISTRO_NAME) {
  app.commandLine.appendSwitch("force-device-scale-factor", "1")
  if (!app.commandLine.hasSwitch("password-store"))
    app.commandLine.appendSwitch("password-store", "gnome-libsecret")
  app.disableHardwareAcceleration()
}
if (messaging) registerPrivilegedSchemes()
const root = join(
  validationPackage
    ? join(process.resourcesPath, "validation-data")
    : isolatedTest
      ? app.getAppPath()
      : app.getPath("appData"),
  messaging
    ? primary
      ? "jiying-desktop-sdk"
      : "jiying-desktop-sdk-messaging"
    : "jiying-desktop-sdk-candidate",
)
mkdirSync(root, { recursive: true, mode: 0o700 })
app.setPath("userData", root)
app.setPath("sessionData", root)
const page = join(__dirname, "../renderer/index.html")
const developmentUrl =
  systemServices && !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
if (developmentUrl && new URL(developmentUrl).origin !== "http://127.0.0.1:20110")
  throw new Error("开发页面地址不受信任")
const pageURL = developmentUrl ? new URL(developmentUrl).href : pathToFileURL(page).href
let main: BrowserWindow | null = null
let stopping = false
function trusted(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame
  if (
    stopping ||
    !main ||
    main.isDestroyed() ||
    event.sender !== main.webContents ||
    !frame ||
    frame !== main.webContents.mainFrame ||
    frame.url !== pageURL
  )
    throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
  return main
}
async function start() {
  if (systemServices) {
    await clearLegacyDesktopData(root).catch(() => {
      console.warn("旧版桌面数据未清理完毕，下次启动时重试")
    })
  }
  let desktop: Awaited<ReturnType<typeof desktopHost>> | undefined
  if (process.platform === "win32")
    app.setAppUserModelId(primary ? "chat.jiying.desktop.next" : "chat.jiying.desktop.sdkcandidate")
  let integrations: ReturnType<typeof installIntegrations> | undefined
  const controller = await sdkAccounts(
    root,
    app.isPackaged
      ? process.resourcesPath
      : primary && !isolatedTest
        ? join(app.getAppPath(), "test-results/sdk-runtime")
        : app.getAppPath(),
    (targetId, problem) => {
      if (main && !main.isDestroyed() && main.webContents.getURL() === pageURL)
        main.webContents.send(SDK_ACCOUNT_CHANNELS.ended, { targetId, message: problem.message })
    },
    isolatedTest,
    messaging
      ? () =>
          !!main &&
          !main.isDestroyed() &&
          main.isVisible() &&
          main.isFocused() &&
          !main.isMinimized() &&
          !desktop?.blocked() &&
          !stopping
      : undefined,
    messaging
      ? (active) => {
          desktop?.bind(active)
          integrations?.bind(active)
        }
      : undefined,
    messaging ? (targetId) => integrations?.beforeLeave(targetId) : undefined,
    messaging
      ? (input) => {
          try {
            return { ...applicationRequest(input), scope: "host" as const }
          } catch {
            return projectRoute(input)
          }
        }
      : undefined,
  )
  const writes = createWriteBarrier()
  function handle<T>(channel: string, operation: (input: unknown) => Promise<T>) {
    ipcMain.handle(channel, async (event, input) => {
      try {
        trusted(event)
        const result = await writes.run(channel, input, () => operation(input))
        trusted(event)
        return { ok: true, data: result }
      } catch (error) {
        const { code, message, retryAfterSeconds } = accountFailure(error, isWrite(channel, input))
        return { ok: false, error: { code, message, retryAfterSeconds } }
      }
    })
  }
  integrations = messaging
    ? installIntegrations(
        controller,
        () => main,
        handle,
        join(
          app.isPackaged
            ? process.resourcesPath
            : primary && !isolatedTest
              ? join(app.getAppPath(), "test-results/sdk-runtime")
              : app.getAppPath(),
          "integrations",
        ),
      )
    : undefined
  registerAuthIpc({ auth: controller, handle, getMainWindow: () => main })
  handle(SDK_ACCOUNT_CHANNELS.cancelThirdParty, (id) => controller.cancelThirdParty(id as string))
  handle(SDK_ACCOUNT_CHANNELS.list, controller.list)
  handle(SDK_ACCOUNT_CHANNELS.switchTo, (input) =>
    controller.switchTo(input as Parameters<typeof controller.switchTo>[0]),
  )
  handle(data.initialize, (id) => controller.initialize(id as string))
  handle(data.leaveRealtime, (id) => controller.leave(id as string))
  handle(READ_CHANNELS.start, async (raw) => {
    const input = raw as ReadScope
    const win = main!
    const reader = controller.reader(input?.targetId)
    desktop?.clearView()
    return reader.start(input, (event) => {
      if (!stopping && main === win && !win.isDestroyed() && win.webContents.getURL() === pageURL) {
        if (event.type === "rooms") desktop?.rooms(input, event.rooms)
        win.webContents.send(READ_CHANNELS.changed, event)
      }
    })
  })
  handle(READ_CHANNELS.stop, async (raw) => {
    const input = raw as ReadScope
    const stopped = controller.reader(input?.targetId).stop(input)
    desktop?.clearView(input)
    return stopped
  })
  handle(READ_CHANNELS.select, async (raw) => {
    const input = raw as ReadScope & ReadQuery
    const selected = controller.reader(input?.targetId).select(input)
    desktop?.focus()
    return selected
  })
  handle(READ_CHANNELS.move, async (raw) => {
    const input = raw as ReadMove
    return controller.reader(input?.targetId).move(input)
  })
  handle(READ_CHANNELS.deselect, async (raw) => {
    const input = raw as ChatTarget
    return controller.reader(input?.targetId).deselect(input)
  })
  handle(READ_CHANNELS.search, async (raw) => {
    const input = raw as ReadScope & ReadSearch
    return controller.reader(input?.targetId).search(input)
  })
  const office = messaging ? installDirectory(controller, () => main, handle) : undefined
  const tasks = office
    ? await installProjects(
        controller,
        () => main,
        page,
        trusted,
        handle,
        office.get,
        writes,
        developmentUrl,
      )
    : undefined
  if (messaging) {
    const toolsFor = (input: ReadScope) => controller.reader(input?.targetId).tools(input)
    handle(CHAT_TOOLS.manage, async (raw) => {
      const input = raw as ToolInput<"manage">
      return toolsFor(input).manage(input)
    })
    handle(CHAT_TOOLS.hidden, async (raw) => {
      const input = raw as ToolInput<"hidden">
      return toolsFor(input).hidden()
    })
    handle(CHAT_TOOLS.history, async (raw) => {
      const input = raw as ToolInput<"history">
      return toolsFor(input).history(input)
    })
    handle(CHAT_TOOLS.localTopics, async (raw) => {
      const input = raw as ToolInput<"localTopics">
      return toolsFor(input).localTopics(input)
    })
    handle(CHAT_TOOLS.localAttachments, async (raw) => {
      const input = raw as ToolInput<"localAttachments">
      return toolsFor(input).localAttachments(input)
    })
    handle(CHAT_TOOLS.selectTopic, async (raw) => {
      const input = raw as ToolInput<"selectTopic">
      return toolsFor(input).selectTopic(input)
    })
    handle(CHAT_TOOLS.typing, async (raw) => {
      const input = raw as ToolInput<"typing">
      return toolsFor(input).typing(input)
    })
    handle(CHAT_TOOLS.reactionUsers, async (raw) => {
      const input = raw as ToolInput<"reactionUsers">
      return toolsFor(input).reactionUsers(input)
    })
    handle(CHAT_TOOLS.stickerList, async (raw) => {
      const input = raw as ToolInput<"stickerList">
      return toolsFor(input).stickerList(input)
    })
    handle(CHAT_TOOLS.stickerImage, async (raw) => {
      const input = raw as ToolInput<"stickerImage">
      return toolsFor(input).stickerImage(input, controller.resources)
    })
    handle(CHAT_TOOLS.stickerEdit, async (raw) => {
      const input = raw as ToolInput<"stickerEdit">
      return toolsFor(input).stickerEdit(input)
    })
    handle(CHAT_TOOLS.sendSticker, async (raw) => {
      const input = raw as ToolInput<"sendSticker">
      return toolsFor(input).sendSticker(input)
    })
    handle(CHAT_TOOLS.usage, async (raw) => {
      const input = raw as ToolInput<"usage">
      return toolsFor(input).usage()
    })
    handle(CHAT_TOOLS.retryConnection, async (raw) => {
      const input = raw as ToolInput<"retryConnection">
      return toolsFor(input).retryConnection()
    })
    function writer(input: WriteInput<"flush">) {
      return controller.reader(input?.targetId).writer(input)
    }
    function bubble(input: WriteInput<"flush">) {
      return controller.reader(input?.targetId).messageActions(input)
    }
    handle(WRITE_CHANNELS.quote, async (raw) => {
      const input = raw as WriteInput<"quote">
      return bubble(input).quote(input)
    })
    handle(WRITE_CHANNELS.edit, async (raw) => {
      const input = raw as WriteInput<"edit">
      return writer(input).edit(input)
    })
    handle(WRITE_CHANNELS.submit, async (raw) => {
      const input = raw as WriteInput<"submit">
      return writer(input).submit(input)
    })
    handle(WRITE_CHANNELS.resolve, async (raw) => {
      const input = raw as WriteInput<"resolve">
      return writer(input).resolve(input)
    })
    handle(WRITE_CHANNELS.retry, async (raw) => {
      const input = raw as WriteInput<"retry">
      return writer(input).retry(input, {
        resources: controller.resources,
        encode: encodeRetryImage,
      })
    })
    handle(WRITE_CHANNELS.deleteFailed, async (raw) => {
      const input = raw as WriteInput<"deleteFailed">
      return writer(input).deleteFailed(input)
    })
    handle(WRITE_CHANNELS.read, async (raw) => {
      const input = raw as WriteInput<"read">
      return writer(input).read(input)
    })
    handle(WRITE_CHANNELS.flush, async (raw) => writer(raw as WriteInput<"flush">).flush())
    handle(WRITE_CHANNELS.members, async (raw) => writer(raw as WriteInput<"members">).members())
    handle(WRITE_CHANNELS.revoke, async (raw) => {
      const input = raw as WriteInput<"revoke">
      return bubble(input).revoke(input)
    })
    handle(WRITE_CHANNELS.reedit, async (raw) => {
      const input = raw as WriteInput<"reedit">
      return bubble(input).reedit(input)
    })
    handle(WRITE_CHANNELS.react, async (raw) => {
      const input = raw as WriteInput<"react">
      return bubble(input).react(input)
    })
    handle(WRITE_CHANNELS.vote, async (raw) => {
      const input = raw as WriteInput<"vote">
      return bubble(input).vote(input)
    })
    handle(WRITE_CHANNELS.forward, async (raw) => {
      const input = raw as WriteInput<"forward">
      return bubble(input).forward(input)
    })
    handle(WRITE_CHANNELS.topic, async (raw) => {
      const input = raw as WriteInput<"topic">
      return (input.action === "create" ? bubble(input) : writer(input)).topic(input)
    })
    handle(WRITE_CHANNELS.cards, async (raw) => {
      const input = raw as WriteInput<"cards">
      return writer(input).cards(input)
    })
    handle(WRITE_CHANNELS.rich, async (raw) => {
      const input = raw as WriteInput<"rich">
      return writer(input).rich(input)
    })
  }
  const media = office
    ? await installMedia(
        controller,
        () => main,
        page,
        isolatedTest,
        handle,
        office.get,
        developmentUrl,
        systemServices,
        () => integrations?.mayUseMicrophone() ?? false,
      )
    : undefined
  const platform =
    systemServices && media
      ? await installPlatform(controller, () => main, handle, media.shortcut, media.recordShortcut)
      : undefined
  if (messaging) {
    const settings = await controller.getAppSettings()
    desktop = await desktopHost(
      () => main,
      settings.notifications,
      isolatedTest,
      (blocked) => {
        if (blocked) controller.stopTyping()
        media?.availability(blocked)
      },
      primary,
      {
        pageURL,
        theme: settings.theme,
        async avatar(scope, key, lifetime) {
          const { client, assets } = controller.reader(scope.targetId).media(scope)
          const asset = assets.find(key)
          const { source } = asset
          if (source.type !== "avatar") return null
          const signal = AbortSignal.any([lifetime, asset.controller.signal])
          const handle = await client.avatars.acquire(source.kind, source.id, {
            cacheOnly: true,
            signal,
          })
          if (!handle) return null
          const image = await readImage(controller.resources, handle, signal, 1024 * 1024)
          return !signal.aborted && assets.find(key) === asset ? image : null
        },
      },
    )
    handle(SDK_DESKTOP_STATUS, async () => desktop!.status())
    handle(shellChannels.setNotificationSettings, async (raw) => {
      await controller.setNotifications(raw as NotificationSettings)
      desktop?.settings((await controller.getAppSettings()).notifications)
      return null
    })
  }
  handle(shellChannels.getAppSettings, async () => {
    const settings = await controller.getAppSettings()
    return platform ? { ...settings, shortcuts: platform.getShortcuts() } : settings
  })
  handle(shellChannels.setTheme, async (value) => {
    const saved = await controller.setTheme(value as ThemePreference)
    desktop?.theme(value as ThemePreference)
    media?.theme(value as ThemePreference)
    tasks?.theme(value as ThemePreference)
    return saved
  })
  handle(shellChannels.setContentZoom, async (value) => {
    const result = await controller.setContentZoom(value as ContentZoom)
    main?.webContents.setZoomFactor(value as number)
    tasks?.zoom(value as ContentZoom)
    return result
  })
  handle(shellChannels.openHomepage, async () => {
    await shell.openExternal(JIYING_HOMEPAGE)
    return null
  })
  function windowFor(event: IpcMainInvokeEvent) {
    if (!stopping && (media?.owns(event) || tasks?.owns(event)))
      return BrowserWindow.fromWebContents(event.sender)!
    return trusted(event)
  }
  ipcMain.handle(shellChannels.windowGetState, (event) => windowFor(event).isMaximized())
  ipcMain.handle(shellChannels.windowMinimize, (event) => windowFor(event).minimize())
  ipcMain.handle(shellChannels.windowToggleMaximize, (event) => {
    const win = windowFor(event)
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(shellChannels.windowClose, (event) => {
    const win = windowFor(event)
    if (win === main && !messaging) app.quit()
    else win.close()
  })
  ipcMain.handle(shellChannels.windowQuit, (event) => {
    trusted(event)
    app.quit()
  })
  let quitting = false
  function drainEdits() {
    const win = main
    if (!messaging || !win || win.isDestroyed() || win.webContents.getURL() !== pageURL)
      return Promise.resolve()
    const nonce = randomUUID()
    return new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        ipcMain.off(WRITE_CHANNELS.drained, receive)
        if (ok) resolve()
        else reject(new Error("draft_handoff_failed"))
      }
      function receive(event: Electron.IpcMainEvent, value: unknown, ok: unknown) {
        if (
          !win ||
          win.isDestroyed() ||
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          value !== nonce
        )
          return
        finish(ok === true)
      }
      const timer = setTimeout(() => finish(false), 5000)
      ipcMain.on(WRITE_CHANNELS.drained, receive)
      win.webContents.send(WRITE_CHANNELS.draining, nonce)
    })
  }
  const beforeQuit = (event: Electron.Event) => {
    // Integration guards can cancel or defer quitting before teardown starts.
    if (event.defaultPrevented) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    writes.freeze()
    desktop?.close()
    platform?.close()
    let canInstall = false
    void drainEdits()
      .finally(async () => {
        const settled = await writes.drain()
        stopping = true
        tasks?.close()
        try {
          await media?.close()
        } finally {
          integrations?.close()
          await controller.close()
        }
        if (!settled) throw new Error("write_handoff_failed")
      })
      .then(() => {
        canInstall = true
      })
      .catch(() =>
        dialog.showErrorBox(
          "账号关闭提醒",
          "存在未确认的操作，请重新打开应用核对消息、任务或草稿，不要重复提交。",
        ),
      )
      .finally(async () => {
        app.off("before-quit", beforeQuit)
        if (canInstall)
          await platform
            ?.afterClose()
            .catch(() => dialog.showErrorBox("安装更新失败", "请重新打开应用检查更新"))
        app.quit()
      })
  }
  app.on("before-quit", beforeQuit)
  if (!messaging) {
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  }
  session.defaultSession.on("will-download", (event) => event.preventDefault())
  const sizes = new MainWindowSizeStore(root)
  const win = new BrowserWindow({
    ...sizes.load(),
    minWidth: MIN_MAIN_WINDOW_SIZE.width,
    minHeight: MIN_MAIN_WINDOW_SIZE.height,
    show: false,
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const }
      : { frame: false }),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      additionalArguments: [
        ...(messaging ? ["--sdk-compose-enabled"] : []),
        ...(primary ? ["--sdk-primary"] : []),
        ...(systemServices ? ["--sdk-desktop-services"] : []),
      ],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  main = win
  win.on("resized", () => {
    if (!win.isMaximized() && !win.isFullScreen()) {
      const { width, height } = win.getNormalBounds()
      try {
        sizes.save({ width, height })
      } catch {
        console.warn("未能保存窗口大小")
      }
    }
  })
  win.on("focus", () => {
    desktop?.focus()
    integrations?.setForeground(true)
  })
  win.on("show", () => integrations?.setForeground(true))
  win.on("restore", () => integrations?.setForeground(true))
  win.on("minimize", () => integrations?.setForeground(false))
  win.on("hide", () => integrations?.setForeground(false))
  const onBlur = () => {
    desktop?.blur()
    controller.stopTyping()
  }
  win.on("blur", onBlur)
  win.on("hide", onBlur)
  if (messaging)
    win.on("close", (event) => {
      if (!stopping) {
        event.preventDefault()
        if (!quitting) app.quit()
      }
    })
  win.webContents.on("render-process-gone", () => {
    desktop?.clearView()
    office?.releaseView()
    tasks?.close()
    controller.releaseReader()
  })
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      desktop?.clearView()
      office?.releaseView()
      tasks?.close()
      controller.releaseReader()
    }
  })
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.webContents.on("will-navigate", (event) => event.preventDefault())
  win.webContents.on("will-attach-webview", (event) => event.preventDefault())
  win.on("closed", () => {
    main = null
    app.quit()
  })
  const notifyMaximized = () =>
    win.webContents.send(shellChannels.windowMaximizedChanged, win.isMaximized())
  win.on("maximize", notifyMaximized)
  win.on("unmaximize", notifyMaximized)
  win.once("ready-to-show", () => win.show())
  win.webContents.setZoomFactor((await controller.getAppSettings()).contentZoom)
  if (developmentUrl) await win.loadURL(pageURL)
  else await win.loadFile(page)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", () => {
    main?.restore()
    main?.show()
    main?.focus()
  })
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      console.error("Desktop SDK 启动失败", accountFailure(error).code)
      dialog.showErrorBox(
        "Desktop SDK 启动失败",
        "请检查 SDK 发行物和桌面配置。不会回退到旧客户端。",
      )
      app.quit()
    })
}
