import { DocumentWorkspace } from "./document-workspace"
import { MeetingWindow } from "./meeting-window"
import { MeetingSettingsView } from "./meeting-settings-view"
import { integrationErrorMessage } from "../../../shared/integration-error"
import { documentWorkspacePath } from "../../../shared/document-workspace"
import { createRTCDisplayMediaHandler, orderDisplaySources } from "./rtc-display-capture"
import { DesktopRTCSystem } from "./rtc-system"
import { bindRTCSystemLifecycle } from "./rtc-system-lifecycle"
import { createRTCIncomingWindow } from "./rtc-incoming-window"
import { RTC_SYSTEM_CHANNELS, type DesktopRTCSystemState } from "../shared/rtc-system"
import { lstat, readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  Notification as SystemNotification,
  session,
  screen,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type NativeImage,
} from "electron"
import { ACCOUNT_DATA_CHANNELS } from "../shared/account-data"
import { AuthFailure, isAuthenticationFailure, isRecord } from "../shared/auth"
import {
  DESKTOP_CHANNELS,
  DEFAULT_CONTENT_ZOOM,
  DEFAULT_NOTIFICATION_SETTINGS,
  EXTERNAL_LINKS,
  isSafeWebUrl,
  JIYING_HOMEPAGE,
  type ContentZoom,
  type IncomingMessageNotification,
  type NotificationSettings,
  type ShortcutSettings,
  type StorageInfo,
  type StorageUsage,
  type SystemInfo,
  type ThemePreference,
} from "../shared/desktop"
import { MEDIA_CHANNELS } from "../shared/media"
import { TASK_WINDOW_CHANNELS } from "../shared/task-window"
import { AuthController, authResult } from "./auth-controller"
import { isMessageNotificationSuppressed } from "./account/message-notification-policy"
import { watchDesktopAvailability } from "./desktop-availability"
import { registerAccountDataIpc } from "./ipc/register-account-data-ipc"
import { registerAuthIpc } from "./ipc/register-auth-ipc"
import { registerContactIpc } from "./ipc/register-contact-ipc"
import { registerMediaIpc } from "./ipc/register-media-ipc"
import { decodePreviewImage } from "./media-preview-image-decoder"
import { MediaPreviewWindow } from "./media-preview-window"
import { MainWindowSizeStore, MIN_MAIN_WINDOW_SIZE } from "./main-window-size"
import { MainWindowMessages } from "./renderer-messages"
import { SystemNotificationAvailability } from "./system-notification-availability"
import { SelectedMessageFileStore } from "./message-files/selected-message-file-store"
import { isAllowedMainWindowPermission } from "./permission-policy"
import {
  registerPrivilegedSchemes,
  registerResourceProtocolHandlers,
} from "./protocols/resource-protocols"
import { createScreenshotProvider, startShortcutTrace } from "./screenshot-provider"
import { compileLocal, liveEnabled, loadLocal, watchLocal } from "./snapkit-dev"
import { ShortcutManager, toggleRecordingShortcut } from "./shortcut-manager"
import { assertTaskWindowAccountRequest, parseTaskWindowChange } from "./task-window-policy"
import { TaskWindows } from "./task-windows"
import { isTrustedReleaseUrl } from "./update-service"
import { UpdateManager, updateCacheDirectory } from "./update-manager"
import { createUnreadAttention } from "./unread-attention"
import { centerWindowWithinWorkArea } from "./window-position"

// WSLg 不会稳定继承 Windows 的 DPI，且硬件视频合成可能只播放声音而显示黑屏。
if (!app.isPackaged && process.platform === "linux" && process.env.WSL_DISTRO_NAME) {
  app.commandLine.appendSwitch("force-device-scale-factor", "1")
  if (!app.commandLine.hasSwitch("password-store")) {
    app.commandLine.appendSwitch("password-store", "gnome-libsecret")
  }
  app.disableHardwareAcceleration()
}

registerPrivilegedSchemes()

// 新客户端与旧版账号和配置隔离。
app.setPath("userData", path.join(app.getPath("appData"), "jiying-desktop-next"))

const snapKitDev = liveEnabled(app.isPackaged, process.argv)
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  if (snapKitDev) {
    dialog.showErrorBox(
      "未启动新的 SnapKit 联调实例",
      "即应已在运行。请先保存工作并完全退出即应，再运行 pnpm dev:snapkit。",
    )
  }
  app.quit()
}

const mainWindowSizeStore = new MainWindowSizeStore(app.getPath("userData"))
let mainWindow: BrowserWindow | null = null
let onChatDocumentGone: (() => void) | undefined
const mainWindowMessages = new MainWindowMessages(() => mainWindow)
const rendererEventChannels = new Set<string>([
  RTC_SYSTEM_CHANNELS.action,
  DESKTOP_CHANNELS.screenCaptureChanged,
  DESKTOP_CHANNELS.openSettings,
  DESKTOP_CHANNELS.requestSignOut,
  DESKTOP_CHANNELS.requestQuit,
  DESKTOP_CHANNELS.openMessageNotification,
  DESKTOP_CHANNELS.playMessageSound,
  DESKTOP_CHANNELS.windowMaximizedChanged,
  DESKTOP_CHANNELS.updateProgress,
  ACCOUNT_DATA_CHANNELS.syncStateChanged,
  ACCOUNT_DATA_CHANNELS.changed,
  ACCOUNT_DATA_CHANNELS.conversationPresenceChanged,
  MEDIA_CHANNELS.downloadProgress,
  TASK_WINDOW_CHANNELS.changed,
])
let contentZoom: ContentZoom = DEFAULT_CONTENT_ZOOM
let tray: Tray | null = null
let unreadAttention: ReturnType<typeof createUnreadAttention> | null = null
let unreadTargetId: string | null = null
let isQuitting = false
const appIconPath = app.isPackaged
  ? path.join(process.resourcesPath, "tray-icon.png")
  : path.join(__dirname, "../../resources/icon.png")
const developmentDockIconPath = path.join(__dirname, "../../resources/mac-dev-dock-icon.png")

function createWindow() {
  if (mainWindow) return
  const workArea = screen.getPrimaryDisplay().workArea
  const bounds = centerWindowWithinWorkArea(workArea, workArea, mainWindowSizeStore.load())
  const window = new BrowserWindow({
    ...bounds,
    minWidth: Math.min(MIN_MAIN_WINDOW_SIZE.width, bounds.width),
    minHeight: Math.min(MIN_MAIN_WINDOW_SIZE.height, bounds.height),
    title: "即应",
    icon: appIconPath,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 8, y: 9 },
        }
      : { frame: false }),
    backgroundColor: "#f8f9fb",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  mainWindow = window
  mainWindowMessages.pause()
  window.webContents.setZoomFactor(contentZoom)
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      mainWindowMessages.pause()
      onChatDocumentGone?.()
    }
  })
  window.webContents.on("render-process-gone", (_event, details) => {
    mainWindowMessages.pause()
    onChatDocumentGone?.()
    console.warn("主窗口渲染进程退出", details.reason, details.exitCode)
  })
  window.webContents.on("did-finish-load", () => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return
    window.webContents.setZoomFactor(contentZoom)
    mainWindowMessages.flush()
  })
  window.removeMenu()
  window.once("ready-to-show", () => window.show())
  let saveSizeTimer: ReturnType<typeof setTimeout> | undefined
  function saveNormalSize() {
    clearTimeout(saveSizeTimer)
    saveSizeTimer = undefined
    const { width, height } = window.getNormalBounds()
    try {
      mainWindowSizeStore.save({ width, height })
    } catch (error) {
      console.warn("无法保存主窗口大小", error)
    }
  }
  window.on("resize", () => {
    if (window.isMaximized() || window.isMinimized() || window.isFullScreen()) return
    clearTimeout(saveSizeTimer)
    saveSizeTimer = setTimeout(saveNormalSize, 300)
  })
  window.on("close", (event) => {
    saveNormalSize()
    if (isQuitting) return
    event.preventDefault()
    window.hide()
  })
  window.on("focus", () => unreadAttention?.setWindowFocused(true))
  window.on("blur", () => unreadAttention?.setWindowFocused(false))
  window.on("hide", () => unreadAttention?.setWindowFocused(false))
  window.on("closed", () => {
    clearTimeout(saveSizeTimer)
    clearUnreadAttention()
    mainWindow = null
    mainWindowMessages.pause()
    onChatDocumentGone?.()
  })
  window.webContents.on("did-start-loading", clearUnreadAttention)
  // did-finish-load can fire while isLoadingMainFrame() is still true.
  window.webContents.on("did-stop-loading", () => mainWindowMessages.flush())
  const sendMaximizedState = () => {
    if (!window.isDestroyed()) {
      mainWindowMessages.send(DESKTOP_CHANNELS.windowMaximizedChanged, window.isMaximized())
    }
  }
  window.on("maximize", sendMaximizedState)
  window.on("unmaximize", sendMaximizedState)
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  window.webContents.on("will-navigate", (event) => event.preventDefault())

  const developmentUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && developmentUrl) {
    const url = new URL(developmentUrl)
    if (url.origin !== "http://127.0.0.1:20110") throw new Error("开发页面地址不受信任")
    void window.loadURL(url.href)
  } else {
    void window.loadFile(path.join(__dirname, "../renderer/index.html"))
  }
}

function showMainWindow() {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.moveTop()
  mainWindow.focus()
}

function openSettings() {
  showMainWindow()
  mainWindowMessages.sendWhenReady(DESKTOP_CHANNELS.openSettings)
}

function requestSignOut() {
  showMainWindow()
  mainWindowMessages.sendWhenReady(DESKTOP_CHANNELS.requestSignOut)
}

function requestQuit() {
  showMainWindow()
  mainWindowMessages.sendWhenReady(DESKTOP_CHANNELS.requestQuit)
}

function quitApp() {
  app.quit()
}

function clearUnreadAttention() {
  unreadTargetId = null
  unreadAttention?.setUnread(false)
  if (process.platform === "darwin") tray?.setTitle("")
}

function createDimmedTrayImage(image: NativeImage): NativeImage {
  const dimmed = nativeImage.createEmpty()
  const size = image.getSize()
  for (const scaleFactor of image.getScaleFactors()) {
    const bitmap = Buffer.from(image.toBitmap({ scaleFactor }))
    for (let offset = 3; offset < bitmap.length; offset += 4) {
      bitmap[offset] = Math.round(bitmap[offset] * 0.1)
    }
    dimmed.addRepresentation({
      buffer: bitmap,
      width: Math.round(size.width * scaleFactor),
      height: Math.round(size.height * scaleFactor),
      scaleFactor,
    })
  }
  return dimmed
}

function createTray() {
  const isMac = process.platform === "darwin"
  const blinkTray = process.platform === "win32"
  const iconFile = isMac ? "trayTemplate.png" : "tray-color.png"
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, iconFile)
    : path.join(__dirname, "../../resources", iconFile)
  const source = nativeImage.createFromPath(iconPath)
  if (source.isEmpty()) throw new Error("无法加载托盘图标")
  if (isMac) source.setTemplateImage(true)
  const trayImage =
    process.platform === "win32"
      ? nativeImage.createFromBuffer(source.toPNG({ scaleFactor: 2 }))
      : source
  const dimmedImage = blinkTray ? createDimmedTrayImage(trayImage) : null
  tray = new Tray(trayImage)
  unreadAttention = createUnreadAttention({
    blink: blinkTray,
    showDimmed: (dimmed) => {
      if (dimmedImage) tray?.setImage(dimmed ? dimmedImage : trayImage)
    },
    setTaskbarAttention: (enabled) => {
      if (process.platform === "win32" && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.flashFrame(enabled)
      }
    },
  })
  unreadAttention.setWindowFocused(mainWindow?.isFocused() ?? false)
  tray.setToolTip("即应")
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "打开即应",
        icon: createTrayMenuIcon("open"),
        click: showMainWindow,
      },
      {
        label: "设置",
        icon: createTrayMenuIcon("settings"),
        click: openSettings,
      },
      { type: "separator" },
      {
        label: "退出登录",
        icon: createTrayMenuIcon("signOut"),
        click: requestSignOut,
      },
      {
        label: "关闭即应",
        icon: createTrayMenuIcon("quit"),
        click: requestQuit,
      },
    ]),
  )
  if (process.platform === "win32") tray.on("click", showMainWindow)
  tray.on("double-click", showMainWindow)
}

function createTrayMenuIcon(type: "open" | "settings" | "signOut" | "quit") {
  const color = type === "signOut" || type === "quit" ? "#fa5151" : "#7d7d7d"
  const graphic =
    type === "open"
      ? `<rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M5 7.5h6M8 5v5"/>`
      : type === "settings"
        ? `<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1"/>`
        : type === "signOut"
          ? `<path d="M7 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H7M9.5 5l3 3-3 3M6 8h6.5"/>`
          : `<path d="M8 2v6M4.5 3.8a6 6 0 1 0 7 0"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${graphic}</svg>`
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  )
}

function assertTrustedSender(event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">) {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
  }
}

if (hasSingleInstanceLock) {
  app.on("second-instance", () => {
    if (app.isReady()) showMainWindow()
    else void app.whenReady().then(showMainWindow)
  })
}

void app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  if (process.platform === "win32") app.setAppUserModelId("chat.jiying.desktop.next")
  if (process.platform === "darwin") {
    app.setActivationPolicy("regular")
    // Icon Composer is compiled into the packaged app's asset catalog. Development
    // builds need its rendered fallback instead of the full-bleed cross-platform PNG.
    if (!app.isPackaged) app.dock?.setIcon(developmentDockIconPath)
    await app.dock?.show()
  }
  const documentWorkspace = new DocumentWorkspace(
    () => mainWindow,
    path.join(__dirname, "../preload/documentWorkspace.cjs"),
    () => auth.getAppSettings().then((settings) => settings.theme),
  )
  const meetingWindow = new MeetingWindow(() =>
    auth.getAppSettings().then((settings) => settings.theme),
  )
  const meetingSettings = new MeetingSettingsView()
  let notificationSettings: NotificationSettings = DEFAULT_NOTIFICATION_SETTINGS
  let activeConversation: { targetId: string; conversationId: string } | null = null
  const activeNotifications = new Set<SystemNotification>()
  const notificationAvailability = new SystemNotificationAvailability()
  const updates = new UpdateManager(updateCacheDirectory(app.getPath("userData")), (progress) => {
    mainWindowMessages.send(DESKTOP_CHANNELS.updateProgress, progress)
  })
  function notifyIncomingMessage(event: IncomingMessageNotification) {
    const window = mainWindow
    if (
      isMessageNotificationSuppressed(
        event,
        activeConversation,
        Boolean(window && !window.isDestroyed() && window.isFocused()),
      )
    ) {
      return
    }
    if (notificationSettings.soundEnabled)
      mainWindowMessages.send(DESKTOP_CHANNELS.playMessageSound)
    void showIncomingMessageNotification(event)
  }
  async function showIncomingMessageNotification(event: IncomingMessageNotification) {
    let createdNotification: SystemNotification | undefined
    try {
      if (!notificationSettings.desktopEnabled || !(await notificationAvailability.canShow()))
        return
      const window = mainWindow
      if (
        isQuitting ||
        !auth.isActiveTarget(event.targetId) ||
        !notificationSettings.desktopEnabled ||
        isMessageNotificationSuppressed(
          event,
          activeConversation,
          Boolean(window && !window.isDestroyed() && window.isFocused()),
        ) ||
        !SystemNotification.isSupported()
      )
        return
      const notification = new SystemNotification({
        title: "即应",
        body: notificationSettings.showMessagePreview
          ? `${event.sender}：${event.summary}`
          : "收到新消息",
        silent: true,
      })
      createdNotification = notification
      activeNotifications.add(notification)
      notification.on("close", () => activeNotifications.delete(notification))
      notification.on("failed", (_event, message) => {
        activeNotifications.delete(notification)
        notificationAvailability.failed()
        console.warn("无法显示桌面通知", message)
      })
      notification.on("click", () => {
        if (isQuitting || !auth.isActiveTarget(event.targetId)) return
        showMainWindow()
        mainWindowMessages.sendWhenReady(
          DESKTOP_CHANNELS.openMessageNotification,
          [
            {
              targetId: event.targetId,
              conversationId: event.conversationId,
              messageId: event.messageId,
            },
          ],
          () => auth.isActiveTarget(event.targetId),
        )
      })
      notification.show()
    } catch (error) {
      if (createdNotification) activeNotifications.delete(createdNotification)
      notificationAvailability.failed()
      console.warn("无法显示桌面通知", error)
    }
  }
  let desktopUnavailable = false
  const auth = new AuthController(app.getPath("userData"), {
    isDesktopActive: () => {
      if (desktopUnavailable || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused())
        return false
      try {
        return powerMonitor.getSystemIdleState(120) === "active"
      } catch {
        // 系统状态不可用时保留手机通知，不影响账号初始化。
        return false
      }
    },
    onAccountInvalidated: invalidateCaptures,
    onSyncStateChange: (event) => {
      if (
        event.state === "failed" &&
        event.error &&
        isAuthenticationFailure(event.error.code) &&
        auth.isActiveTarget(event.targetId)
      ) {
        invalidateCaptures()
      }
      mainWindowMessages.send(ACCOUNT_DATA_CHANNELS.syncStateChanged, event)
    },
    onDataChanged: (event) => mainWindowMessages.send(ACCOUNT_DATA_CHANNELS.changed, event),
    onIncomingMessage: notifyIncomingMessage,
    onConversationPresenceChanged: (event) =>
      mainWindowMessages.send(ACCOUNT_DATA_CHANNELS.conversationPresenceChanged, event),
    onMediaProgress: (event) => mainWindowMessages.send(MEDIA_CHANNELS.downloadProgress, event),
  })
  app.on("browser-window-focus", () => auth.refreshPushPresence())
  app.on("browser-window-blur", () => auth.refreshPushPresence())
  const suspendPresence = () => {
    desktopUnavailable = true
    auth.refreshPushPresence()
  }
  const resumePresence = () => {
    desktopUnavailable = false
    auth.refreshPushPresence()
  }
  powerMonitor.on("lock-screen", suspendPresence)
  powerMonitor.on("suspend", suspendPresence)
  powerMonitor.on("unlock-screen", resumePresence)
  powerMonitor.on("resume", resumePresence)
  const rtcSystem = new DesktopRTCSystem({
    isActiveTarget: (id) => auth.isActiveTarget(id),
    createWindow: (call, action, closed) =>
      createRTCIncomingWindow(
        path.join(__dirname, "../preload/rtcIncoming.cjs"),
        call,
        action,
        closed,
      ),
    preventSleep: () => powerSaveBlocker.start("prevent-app-suspension"),
    allowSleep: (id) => {
      if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id)
    },
    backgroundThrottling: (enabled) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.setBackgroundThrottling(enabled)
    },
    action: (event) => {
      showMainWindow()
      mainWindowMessages.send(RTC_SYSTEM_CHANNELS.action, event)
    },
  })
  const disposeRTCSystemLifecycle = bindRTCSystemLifecycle(rtcSystem, () => mainWindow)
  const mediaPreview = new MediaPreviewWindow(
    path.join(__dirname, "../preload/mediaPreview.cjs"),
    path.join(__dirname, "../renderer/index.html"),
    !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined,
    () => mainWindow,
  )
  const taskWindows = new TaskWindows(
    path.join(__dirname, "../preload/index.cjs"),
    path.join(__dirname, "../renderer/index.html"),
    !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined,
    () => mainWindow,
    () => contentZoom,
    appIconPath,
    (change) => {
      mainWindowMessages.send(TASK_WINDOW_CHANNELS.changed, change)
    },
  )
  const selectedMessageFiles = new SelectedMessageFileStore(app.getPath("userData"))
  const localSnapKit = snapKitDev ? path.resolve(app.getAppPath(), "../../../snapkit") : null
  const traceShortcut =
    !app.isPackaged && process.platform === "darwin" && process.env.SNAPKIT_TRACE === "1"
  let stopSnapKitWatch: (() => void) | undefined
  const screenshotProvider = createScreenshotProvider(
    localSnapKit
      ? async () => {
          // 诊断脚本只转发本次 GUI 进程的 stderr，重启会断开采样管道。
          if (!isQuitting && !traceShortcut) {
            stopSnapKitWatch = watchLocal(localSnapKit, () => {
              screenshotProvider.whenIdle(() => {
                if (isQuitting) return
                console.info("[SnapKit 联调] 构建成功，重新启动开发版")
                app.relaunch({ args: [app.getAppPath(), "--snapkit-dev"] })
                app.quit()
              })
            })
            console.info("[SnapKit 联调] 正在监听本地源码")
          }
          return loadLocal(await compileLocal(localSnapKit))
        }
      : undefined,
    // 从 0.3.3 起，macOS 发布包也必须在按键时就建立前台应用和 Space 的焦点基线。
    {
      nativeWarmup: process.platform === "darwin",
      onStateChange: (state) =>
        mainWindowMessages.send(DESKTOP_CHANNELS.screenCaptureChanged, state),
    },
  )
  function discardChatRecording() {
    screenshotProvider.cancelRecording()
    void selectedMessageFiles.discardRecordings()
  }
  async function invalidateCaptures() {
    await Promise.allSettled([
      screenshotProvider.cancel(),
      selectedMessageFiles.discardRecordings(),
    ])
  }
  onChatDocumentGone = () => {
    activeConversation = null
    discardChatRecording()
  }
  const stopDesktopWatch = watchDesktopAvailability(powerMonitor, (unavailable) => {
    desktopUnavailable = unavailable
    if (unavailable) screenshotProvider.cancel()
    auth.refreshPushPresence()
  })
  const captureScreenshot = async (shortcut = false) => {
    const mark = startShortcutTrace(shortcut && traceShortcut)
    if (
      auth.isSigningOut() ||
      desktopUnavailable ||
      powerMonitor.getSystemIdleState(1) === "locked"
    )
      return
    mark?.("unlocked")
    await screenshotProvider.capture(mark)
  }
  const shortcuts = new ShortcutManager(
    showMainWindow,
    () => captureScreenshot(true),
    async () => {
      if (
        isQuitting ||
        auth.isSigningOut() ||
        desktopUnavailable ||
        powerMonitor.getSystemIdleState(1) === "locked"
      )
        return
      await toggleRecordingShortcut(screenshotProvider, () =>
        screenshotProvider.record(selectedMessageFiles),
      )
    },
  )
  try {
    const settings = await auth.getAppSettings()
    notificationSettings = settings.notifications
    contentZoom = settings.contentZoom
    shortcuts.initialize(settings.shortcuts)
  } catch (error) {
    console.warn("无法注册全局快捷键", error)
  }
  registerResourceProtocolHandlers(auth, selectedMessageFiles)
  function handleIpc<T>(channel: string, operation: (input: unknown) => Promise<T>) {
    ipcMain.handle(channel, (event, input: unknown) =>
      authResult(async () => {
        if (taskWindows.ownsSender(event.sender) && event.senderFrame === event.sender.mainFrame) {
          assertTaskWindowAccountRequest(taskWindows.getContext(event.sender), channel, input)
        } else {
          assertTrustedSender(event)
        }
        return operation(input)
      }),
    )
  }
  handleIpc(RTC_SYSTEM_CHANNELS.sync, async (input) => {
    rtcSystem.sync(input as DesktopRTCSystemState)
    return null
  })
  handleIpc(RTC_SYSTEM_CHANNELS.clear, async (input) => {
    if (
      isRecord(input) &&
      typeof input.targetId === "string" &&
      typeof input.controllerId === "string"
    )
      rtcSystem.clear(input.targetId, input.controllerId)
    return null
  })
  ipcMain.on(DESKTOP_CHANNELS.rendererReady, (event, channel: unknown, ready: unknown) => {
    if (
      typeof channel !== "string" ||
      !rendererEventChannels.has(channel) ||
      typeof ready !== "boolean"
    )
      return
    try {
      assertTrustedSender(event)
    } catch {
      // Subscriptions from old frames or task windows must not mark the main frame ready.
      return
    }
    mainWindowMessages.setReady(channel, ready)
    if (ready && channel === DESKTOP_CHANNELS.screenCaptureChanged) {
      mainWindowMessages.send(channel, screenshotProvider.state())
    }
  })
  function windowForControl(event: IpcMainInvokeEvent) {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (
      !window ||
      event.senderFrame !== event.sender.mainFrame ||
      (window !== mainWindow &&
        !mediaPreview.ownsSender(event.sender) &&
        !taskWindows.ownsSender(event.sender))
    ) {
      throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
    }
    return window
  }
  ipcMain.handle(DESKTOP_CHANNELS.windowGetState, (event) => windowForControl(event).isMaximized())
  ipcMain.handle(DESKTOP_CHANNELS.windowMinimize, (event) => {
    windowForControl(event).minimize()
  })
  ipcMain.handle(DESKTOP_CHANNELS.windowToggleMaximize, (event) => {
    const window = windowForControl(event)
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  ipcMain.handle(DESKTOP_CHANNELS.windowClose, (event) => {
    windowForControl(event).close()
  })
  ipcMain.handle(DESKTOP_CHANNELS.windowQuit, (event) => {
    assertTrustedSender(event)
    quitApp()
  })
  handleIpc(TASK_WINDOW_CHANNELS.open, async (input) => {
    await taskWindows.open(input)
    return null
  })
  ipcMain.handle(TASK_WINDOW_CHANNELS.initialize, (event) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new AuthFailure("untrusted_sender", "任务窗口请求来源不受信任")
    }
    return taskWindows.initialize(event.sender)
  })
  ipcMain.handle(TASK_WINDOW_CHANNELS.notifyChanged, (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new AuthFailure("untrusted_sender", "任务窗口请求来源不受信任")
    }
    if (taskWindows.ownsSender(event.sender)) {
      const context = taskWindows.getContext(event.sender)
      if (input !== undefined) {
        const change = parseTaskWindowChange(input)
        if (change.targetId !== context.targetId || change.projectId !== context.projectId)
          throw new AuthFailure("untrusted_sender", "任务窗口请求来源不受信任")
      }
      taskWindows.notifyChanged(event.sender)
    } else {
      assertTrustedSender(event)
      taskWindows.notifyProjectChanged(parseTaskWindowChange(input), event.sender)
    }
  })
  ipcMain.handle(TASK_WINDOW_CHANNELS.getTheme, (event) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new AuthFailure("untrusted_sender", "任务窗口请求来源不受信任")
    }
    taskWindows.getContext(event.sender)
    return auth.getAppSettings().then((settings) => settings.theme)
  })
  ipcMain.handle(TASK_WINDOW_CHANNELS.editText, (event, action: unknown) =>
    authResult(async () => {
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new AuthFailure("untrusted_sender", "任务窗口请求来源不受信任")
      }
      taskWindows.getContext(event.sender)
      if (action !== "copy" && action !== "cut" && action !== "paste" && action !== "delete") {
        throw new AuthFailure("invalid_edit_action", "不支持的编辑操作")
      }
      event.sender[action]()
      return null
    }),
  )
  ipcMain.handle(MEDIA_CHANNELS.previewInitialize, (event) => {
    if (event.senderFrame !== event.sender.mainFrame || !mediaPreview.ownsSender(event.sender)) {
      throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
    }
    return mediaPreview.getPayload(event.sender)
  })
  ipcMain.handle(MEDIA_CHANNELS.previewGetTheme, (event) => {
    if (event.senderFrame !== event.sender.mainFrame || !mediaPreview.ownsSender(event.sender)) {
      throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
    }
    return auth.getAppSettings().then((settings) => settings.theme)
  })
  async function currentPreviewFile(event: IpcMainInvokeEvent) {
    if (event.senderFrame !== event.sender.mainFrame || !mediaPreview.ownsSender(event.sender)) {
      throw new AuthFailure("untrusted_sender", "窗口请求来源不受信任")
    }
    const source = mediaPreview.getSource(event.sender)
    const payload = mediaPreview.getPayload(event.sender)
    const filePath =
      source.kind === "cached"
        ? (await auth.getCachedMediaResource(source.targetId, source.cacheKey)).filePath
        : source.kind === "outgoing"
          ? (await auth.getOutgoingMedia(source.targetId, source.clientMessageId)).filePath
          : await auth.getAvatarResourceFilePath(source.targetId, source.resourceKey)
    const file = await stat(filePath).catch(() => null)
    if (!file?.isFile()) throw new AuthFailure("media_not_found", "媒体文件不存在")
    if (mediaPreview.getSource(event.sender) !== source) {
      throw new AuthFailure("preview_changed", "预览内容已更换，请重试")
    }
    return { payload, source, filePath, sizeBytes: file.size }
  }
  ipcMain.handle(MEDIA_CHANNELS.previewRevealCurrent, (event) =>
    authResult(async () => {
      const { filePath } = await currentPreviewFile(event)
      shell.showItemInFolder(filePath)
      return null
    }),
  )
  ipcMain.handle(MEDIA_CHANNELS.previewCopyImage, (event) =>
    authResult(async () => {
      const { payload, source, filePath, sizeBytes } = await currentPreviewFile(event)
      if (payload.category !== "image") {
        throw new AuthFailure("unsupported_media_copy", "仅图片支持复制")
      }
      if (sizeBytes > 20 * 1024 * 1024) {
        throw new AuthFailure("media_too_large", "图片过大，无法复制")
      }
      const bytes = await readFile(filePath)
      const image = await decodePreviewImage(bytes, payload.contentType)
      const { width, height } = image.getSize()
      if (width * height > 25_000_000) {
        throw new AuthFailure("media_too_large", "图片尺寸过大，无法复制")
      }
      if (mediaPreview.getSource(event.sender) !== source) {
        throw new AuthFailure("preview_changed", "预览内容已更换，请重试")
      }
      clipboard.writeImage(image)
      return null
    }),
  )
  registerMediaIpc({ handle: handleIpc, auth, mediaPreview })
  auth.setMeetingPresenceReader((targetId, configuration, offset) =>
    meetingSettings.activeMeetings({ ...auth.documentWorkspaceCredentials(targetId), launch: async () => configuration }, offset),
  )
  registerAccountDataIpc({
    handle: handleIpc,
    auth,
    selectedMessageFiles,
    getMainWindow: () => mainWindow,
    onMeetingLaunch: (targetId, launch) => {
      if (auth.isActiveTarget(targetId)) meetingWindow.rememberConfiguration(targetId, launch)
    },
    readActiveMeetings: (targetId, offset) =>
      meetingSettings.activeMeetings(auth.documentWorkspaceCredentials(targetId), offset),
  })
  registerContactIpc({
    handle: handleIpc,
    operations: {
      refreshContacts: (targetId) => auth.refreshContacts(targetId),
      openContactConversation: (input) => auth.openContactConversation(input),
      createClientApp: (input) => auth.createClientApp(input),
      getClientApp: (input) => auth.getClientApp(input),
      updateClientApp: (input) => auth.updateClientApp(input),
      deleteClientApp: (input) => auth.deleteClientApp(input),
      regenerateClientAppSecret: (input) => auth.regenerateClientAppSecret(input),
      selectClientAppAvatar: async (targetId) => {
        const parent = mainWindow
        if (!parent) throw new AuthFailure("window_unavailable", "主窗口不可用")
        return selectedMessageFiles.selectAppAvatar(targetId, parent)
      },
      uploadClientAppAvatar: async (input) => {
        const selected = selectedMessageFiles.getMedia(
          input.selectionToken,
          input.targetId,
          "image",
          "invalid_image_selection",
        )
        await selectedMessageFiles.assertUnchanged(
          selected,
          "image_changed",
          "所选图片已发生变化，请重新选择",
        )
        const app = await auth.uploadClientAppAvatar(
          { targetId: input.targetId, id: input.appId },
          {
            path: selected.path,
            name: selected.name,
            contentType: selected.contentType ?? "application/octet-stream",
          },
        )
        await selectedMessageFiles.release(input.selectionToken, input.targetId)
        return app
      },
    },
  })
  registerAuthIpc({
    handle: handleIpc,
    auth,
    getMainWindow: () => mainWindow,
    onDocumentsEnabled: (targetId) => {
      // Info is also available before sign-in; only a current account may warm.
      void Promise.resolve()
        .then(() => documentWorkspace.warm(auth.documentWorkspaceCredentials(targetId)))
        .catch(() => undefined)
    },
    onSignOut: () => {
      activeConversation = null
      invalidateCaptures()
      clearUnreadAttention()
      taskWindows.closeAll()
      documentWorkspace.closeAll()
      meetingWindow.closeAll()
      meetingSettings.close()
    },
  })
  handleIpc(DESKTOP_CHANNELS.layoutDocuments, async (input) => {
    if (
      !isRecord(input) ||
      typeof input.targetId !== "string" ||
      (input.bounds !== null && !isRecord(input.bounds))
    )
      throw new AuthFailure("invalid_request", "文档区域无效")
    auth.documentWorkspaceCredentials(input.targetId)
    return documentWorkspace.layout(
      input.targetId,
      input.bounds as import("./document-workspace").WorkspaceBounds | null,
    )
  })
  handleIpc(DESKTOP_CHANNELS.openDocuments, async (input) => {
    if (!isRecord(input)) throw new AuthFailure("invalid_request", "文档请求无效")
    const target = {
      projectId: input.projectId as string | undefined,
      documentId: input.documentId as string | undefined,
      documentType: input.documentType as string | undefined,
      integrationId: input.integrationId as string | undefined,
      resourceId: input.resourceId as string | undefined,
    }
    documentWorkspacePath(target)
    if (!isRecord(input.bounds)) throw new AuthFailure("invalid_request", "文档区域尺寸无效")
    return documentWorkspace.open(auth.documentWorkspaceCredentials(input.targetId), {
      ...target,
      bounds: input.bounds as unknown as import("./document-workspace").WorkspaceBounds,
    })
  })
  handleIpc(DESKTOP_CHANNELS.openHomepage, async () => {
    await shell.openExternal(JIYING_HOMEPAGE)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.meetingPreferences, async (input) => {
    if (
      !isRecord(input) ||
      typeof input.targetId !== "string" ||
      (input.change !== undefined && !isRecord(input.change))
    )
      throw new AuthFailure("invalid_request", "会议设置无效")
    try {
      const credentials = auth.documentWorkspaceCredentials(input.targetId)
      return await meetingSettings.preferences(
        {
          ...credentials,
          launch: async () => {
            const configuration = await credentials.launch()
            await credentials.assertCurrent()
            meetingWindow.rememberConfiguration(credentials.targetId, configuration)
            return configuration
          },
        },
        input.change as import("../shared/desktop").MeetingNotificationPreferences | undefined,
      )
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      throw new AuthFailure(
        "meeting_preferences_failed",
        integrationErrorMessage(error, "会议通知设置暂不可用，请重试"),
      )
    }
  })
  handleIpc(DESKTOP_CHANNELS.openMeeting, async (input) => {
    if (
      !isRecord(input) ||
      typeof input.targetId !== "string" ||
      (input.path !== undefined && typeof input.path !== "string") ||
      (input.params !== undefined &&
        (!isRecord(input.params) ||
          !Object.values(input.params).every((value) => typeof value === "string")))
    )
      throw new AuthFailure("invalid_request", "会议入口无效")
    const targetId = input.targetId
    const credentials = auth.documentWorkspaceCredentials(targetId)
    return meetingWindow.open(
      credentials,
      input.path,
      input.params as Record<string, string> | undefined,
    )
  })
  handleIpc(DESKTOP_CHANNELS.openExternalLink, async (input) => {
    if (
      typeof input !== "string" ||
      (!(EXTERNAL_LINKS as readonly string[]).includes(input) && !isTrustedReleaseUrl(input))
    ) {
      throw new AuthFailure("invalid_external_link", "外部链接不受信任")
    }
    await shell.openExternal(input)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.openWebLink, async (input) => {
    if (!isSafeWebUrl(input)) {
      throw new AuthFailure("invalid_web_link", "网页链接不正确")
    }
    await shell.openExternal(input)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.copyText, async (input) => {
    if (typeof input !== "string" || !input || input.length > 1_000_000) {
      throw new AuthFailure("invalid_clipboard_text", "复制内容不正确")
    }
    clipboard.writeText(input)
    return null
  })
  ipcMain.handle(DESKTOP_CHANNELS.editComposer, (event, action: unknown) =>
    authResult(async () => {
      assertTrustedSender(event)
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw new AuthFailure("invalid_window", "仅聊天窗口可编辑输入框")
      }
      if (action !== "copy" && action !== "cut" && action !== "paste" && action !== "delete") {
        throw new AuthFailure("invalid_edit_action", "不支持的编辑操作")
      }
      mainWindow.webContents[action]()
      return null
    }),
  )
  handleIpc(DESKTOP_CHANNELS.checkForUpdates, () => updates.check())
  handleIpc(DESKTOP_CHANNELS.downloadUpdate, async () => {
    await updates.download()
    return null
  })
  handleIpc(DESKTOP_CHANNELS.installUpdate, async () => {
    await updates.install()
    return null
  })
  handleIpc(DESKTOP_CHANNELS.restartToInstallUpdate, async () => {
    await updates.restartToInstall()
    return null
  })
  handleIpc(DESKTOP_CHANNELS.getSystemInfo, async () => getSystemInfo())
  handleIpc(DESKTOP_CHANNELS.getStorageInfo, async () => getStorageInfo())
  handleIpc(DESKTOP_CHANNELS.openStorageDirectory, async () => {
    const error = await shell.openPath(app.getPath("userData"))
    if (error) throw new AuthFailure("storage_open_failed", "无法打开应用存储目录")
    return null
  })
  handleIpc(DESKTOP_CHANNELS.calculateStorageUsage, async () => calculateStorageUsage())
  handleIpc(DESKTOP_CHANNELS.getAppSettings, async () => ({
    ...(await auth.getAppSettings()),
    shortcuts: shortcuts.getSettings(),
  }))
  handleIpc(DESKTOP_CHANNELS.captureScreenshot, async () => {
    await captureScreenshot()
    return null
  })
  handleIpc(DESKTOP_CHANNELS.stopScreenRecording, async (token) => {
    if (typeof token !== "string" || !token) {
      throw new AuthFailure("invalid_input", "录屏会话无效")
    }
    screenshotProvider.stopRecording(token)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.recordScreen, async (input) => {
    const chat = activeConversation
    if (
      !chat ||
      !isRecord(input) ||
      input.targetId !== chat.targetId ||
      input.conversationId !== chat.conversationId
    ) {
      throw new AuthFailure("invalid_target", "请在当前对话中发起录屏")
    }
    const allowed = () =>
      !isQuitting &&
      !auth.isSigningOut() &&
      auth.isActiveTarget(chat.targetId) &&
      !desktopUnavailable &&
      powerMonitor.getSystemIdleState(1) !== "locked" &&
      activeConversation === chat
    if (!allowed()) return null
    const media = await screenshotProvider.record(
      selectedMessageFiles,
      chat.targetId,
      chat.conversationId,
    )
    if (media && !allowed()) {
      await selectedMessageFiles.release(media.token, chat.targetId).catch(() => undefined)
      return null
    }
    if (media) showMainWindow()
    return media
  })
  handleIpc(DESKTOP_CHANNELS.setTheme, async (input) => {
    const theme = input as ThemePreference
    await auth.setTheme(theme)
    mediaPreview.notifyThemeChanged(theme)
    taskWindows.notifyThemeChanged(theme)
    await documentWorkspace.syncTheme(theme).catch(() => undefined)
    await meetingWindow.syncTheme(theme).catch(() => undefined)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setContentZoom, async (input) => {
    const zoom = input as ContentZoom
    await auth.setContentZoom(zoom)
    contentZoom = zoom
    mainWindow?.webContents.setZoomFactor(zoom)
    taskWindows.setZoom(zoom)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setNotificationSettings, async (input) => {
    await auth.setNotificationSettings(input as NotificationSettings)
    notificationSettings = (await auth.getAppSettings()).notifications
    return null
  })
  handleIpc(DESKTOP_CHANNELS.openNotificationSettings, async () => {
    const settingsUrl =
      process.platform === "darwin"
        ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        : process.platform === "win32"
          ? "ms-settings:notifications"
          : null
    if (!settingsUrl) {
      throw new AuthFailure("notification_settings_unavailable", "请在系统设置中开启通知权限")
    }
    await shell.openExternal(settingsUrl)
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setUnreadAttention, async (input) => {
    if (
      !isRecord(input) ||
      typeof input.targetId !== "string" ||
      !input.targetId ||
      input.targetId.length > 128 ||
      !Number.isInteger(input.unreadCount) ||
      (input.unreadCount as number) < 0 ||
      (input.unreadCount as number) > 100
    ) {
      throw new AuthFailure("invalid_input", "未读提醒参数不正确")
    }
    const unreadCount = input.unreadCount as number
    if (unreadCount > 0) {
      if (!auth.isActiveTarget(input.targetId)) return null
      unreadTargetId = input.targetId
      unreadAttention?.setUnread(true)
      if (process.platform === "darwin") {
        tray?.setTitle(unreadCount > 99 ? "99+" : String(unreadCount), {
          fontType: "monospacedDigit",
        })
      }
    } else if (unreadTargetId === input.targetId) {
      clearUnreadAttention()
    }
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setActiveConversation, async (input) => {
    if (
      !isRecord(input) ||
      typeof input.targetId !== "string" ||
      !input.targetId ||
      input.targetId.length > 128 ||
      (input.conversationId !== null &&
        (typeof input.conversationId !== "string" ||
          !input.conversationId ||
          input.conversationId.length > 128))
    ) {
      throw new AuthFailure("invalid_input", "当前对话参数不正确")
    }
    if (auth.isActiveTarget(input.targetId)) {
      if (
        activeConversation?.targetId === input.targetId &&
        activeConversation.conversationId === input.conversationId
      )
        return null
      discardChatRecording()
      activeConversation = input.conversationId
        ? { targetId: input.targetId, conversationId: input.conversationId }
        : null
    }
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setShortcutSettings, async (input) => {
    const settings = input as ShortcutSettings
    const previous = shortcuts.getSettings()
    shortcuts.update(settings)
    try {
      await auth.setShortcutSettings(settings)
    } catch (error) {
      shortcuts.update(previous)
      throw error
    }
    return null
  })
  handleIpc(DESKTOP_CHANNELS.setShortcutRecording, async (input) => {
    if (typeof input !== "boolean") {
      throw new AuthFailure("invalid_shortcut_recording", "快捷键录入状态不正确")
    }
    shortcuts.setRecording(input)
    return null
  })
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      isAllowedMainWindowPermission(
        permission,
        contents === mainWindow?.webContents,
        details.isMainFrame,
      ),
    ),
  )
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    isAllowedMainWindowPermission(
      permission,
      contents === mainWindow?.webContents,
      details.isMainFrame,
    ),
  )
  session.defaultSession.setDisplayMediaRequestHandler(
    createRTCDisplayMediaHandler({
      platform: process.platform,
      isMainFrame: (frame) => frame === mainWindow?.webContents.mainFrame,
      selectSource: async () => {
        const { desktopCapturer, dialog } = await import("electron")
        const sources = orderDisplaySources(
          await desktopCapturer.getSources({ types: ["screen", "window"] }),
        ).slice(0, 8)
        if (sources.length === 0) return undefined
        const { response } = await dialog.showMessageBox(mainWindow!, {
          type: "question",
          title: "共享屏幕",
          message: "选择要共享的屏幕或窗口",
          buttons: [...sources.map((source) => source.name), "取消"],
          cancelId: sources.length,
          defaultId: sources.length,
        })
        return sources[response]
      },
    }),
    { useSystemPicker: true },
  )
  session.defaultSession.on("will-download", (event) => event.preventDefault())

  createWindow()
  createTray()
  app.on("activate", showMainWindow)
  app.prependListener("before-quit", (event) => {
    if (!documentWorkspace.canClose() || !meetingWindow.canQuit()) event.preventDefault()
  })
  let waitingForCleanup = false
  function beforeQuit(event: Electron.Event) {
    if (event.defaultPrevented) return
    documentWorkspace.closeAll()
    meetingWindow.closeAll()
    meetingSettings.close()
    disposeRTCSystemLifecycle()
    if (waitingForCleanup) {
      event.preventDefault()
      return
    }
    clearUnreadAttention()
    shortcuts.close()
    stopDesktopWatch()
    stopSnapKitWatch?.()
    onChatDocumentGone = undefined
    const stopping = screenshotProvider.close()
    const removing = selectedMessageFiles.discardRecordings()
    if (stopping || removing) {
      // 清理完成前，重复的退出请求也不能越过等待。
      event.preventDefault()
      waitingForCleanup = true
      void Promise.allSettled([stopping, removing]).then(() => {
        app.off("before-quit", beforeQuit)
        app.quit()
      })
    } else {
      app.off("before-quit", beforeQuit)
    }
    mediaPreview.close()
    auth.close()
  }
  app.on("before-quit", beforeQuit)
})

function getStorageInfo(): StorageInfo {
  return { directoryPath: app.getPath("userData") }
}

async function calculateStorageUsage(): Promise<StorageUsage> {
  const root = app.getPath("userData")
  const directories = [root]
  let bytes = 0
  while (directories.length > 0) {
    const directory = directories.pop()!
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      if (directory === root) {
        throw new AuthFailure("storage_unavailable", "无法读取应用存储目录")
      }
      continue
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        directories.push(entryPath)
      } else if (entry.isFile()) {
        try {
          bytes += (await lstat(entryPath)).size
        } catch {
          // 计算期间被删除或暂时不可访问的文件不计入总量。
        }
      }
    }
  }
  return { bytes }
}

function getSystemInfo(): SystemInfo {
  const type =
    process.platform === "win32"
      ? "Windows"
      : process.platform === "darwin"
        ? "macOS"
        : process.platform === "linux"
          ? "Linux"
          : null
  if (!type) throw new AuthFailure("unsupported_platform", "无法识别当前操作系统")
  return { type, version: process.getSystemVersion(), architecture: process.arch }
}

app.on("before-quit", (event) => {
  if (event.defaultPrevented) return
  isQuitting = true
  tray?.destroy()
  tray = null
})
