import type { AccountDataBridge, SelectedMessageMedia } from "./account-data"
import type { AuthBridge, AuthResult } from "./auth"
import type { MediaBridge } from "./media"

export type ThemePreference = "light" | "dark" | "system"
export const CONTENT_ZOOM_OPTIONS = [0.8, 0.9, 1, 1.15, 1.3] as const
export type ContentZoom = (typeof CONTENT_ZOOM_OPTIONS)[number]
export const DEFAULT_CONTENT_ZOOM: ContentZoom = 1
export const CONTENT_ZOOM_VERSION = 2 as const
export function isContentZoom(value: unknown): value is ContentZoom {
  return CONTENT_ZOOM_OPTIONS.some((option) => option === value)
}
export function normalizeContentZoom(value: unknown, version: unknown): ContentZoom {
  return version === CONTENT_ZOOM_VERSION && isContentZoom(value) ? value : DEFAULT_CONTENT_ZOOM
}
export type DesktopPlatform = "windows" | "macos" | "linux"
export type ScreenCaptureState = {
  recordingAvailable: boolean
  busy: "screenshot" | "recording" | null
  /** 仅首帧就绪且仍能停止时提供，过期令牌不能操作下一次录制。 */
  stopToken?: string
}
export type ShortcutSettings = {
  showWindow: string
  screenshot: string
  recordScreen: string
  search: string
}
export const DEFAULT_SHORTCUTS: ShortcutSettings = {
  showWindow: "Alt+J",
  screenshot: "Alt+S",
  recordScreen: "Alt+R",
  search: "CommandOrControl+F",
}
export type NotificationSettings = {
  soundEnabled: boolean
  desktopEnabled: boolean
  showMessagePreview: boolean
}
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  soundEnabled: true,
  desktopEnabled: true,
  showMessagePreview: true,
}

export function normalizeNotificationSettings(value: unknown): NotificationSettings {
  const stored =
    value && typeof value === "object" ? (value as Partial<NotificationSettings>) : null
  return {
    soundEnabled: typeof stored?.soundEnabled === "boolean" ? stored.soundEnabled : true,
    desktopEnabled: typeof stored?.desktopEnabled === "boolean" ? stored.desktopEnabled : true,
    showMessagePreview: stored?.showMessagePreview === true,
  }
}
export type IncomingMessageNotification = {
  targetId: string
  conversationId: string
  messageId: string
  sender: string
  summary: string
}
export type AppSettings = {
  theme: ThemePreference
  contentZoom: ContentZoom
  shortcuts: ShortcutSettings
  notifications: NotificationSettings
}

export const JIYING_HOMEPAGE = "https://jiying.chat/"
export const MAGICCHAT_REPOSITORY = "https://github.com/chaitin/MagicChat"
export const MAGICCHAT_APP_DEVELOPMENT = `${MAGICCHAT_REPOSITORY}/blob/main/APPLICATION_DEVELOPMENT.md`
export const EXTERNAL_LINKS = [
  JIYING_HOMEPAGE,
  "https://chaitin.cn/",
  "https://baizhi.cloud/",
  MAGICCHAT_REPOSITORY,
  MAGICCHAT_APP_DEVELOPMENT,
] as const

export type ReleasePlatform = "windows" | "macos" | "linux-amd" | "linux-arm"
export type UpdateInfo = {
  platform: ReleasePlatform
  currentVersion: string
  currentBuildId: number
  latestVersion: string
  latestBuildId: number
  downloadUrl: string
  updateFeed?: string
  updateAvailable: boolean
}
export type UpdateProgress = { received: number; total: number | null; percent: number | null }

export type StorageInfo = {
  directoryPath: string
}
export type StorageUsage = {
  bytes: number
}

export type SystemInfo = {
  type: "Windows" | "macOS" | "Linux"
  version: string
  architecture: string
}

export const DESKTOP_CHANNELS = {
  openMeeting: "desktop-next:v1:open-meeting",
  meetingPreferences: "desktop-next:v1:meeting-preferences",
  openDocuments: "desktop-next:v1:open-documents",
  layoutDocuments: "desktop-next:v1:layout-documents",
  documentOpenFailed: "desktop-next:v1:document-open-failed",
  rendererReady: "desktop-next:v1:renderer-ready",
  openHomepage: "desktop-next:v1:open-homepage",
  openExternalLink: "desktop-next:v1:open-external-link",
  openWebLink: "desktop-next:v1:open-web-link",
  copyText: "desktop-next:v1:clipboard-copy-text",
  editComposer: "desktop-next:v1:edit-composer",
  captureScreenshot: "desktop-next:v1:capture-screenshot",
  recordScreen: "desktop-next:v1:record-screen",
  stopScreenRecording: "desktop-next:v1:stop-screen-recording",
  screenCaptureChanged: "desktop-next:v1:screen-capture-changed",
  checkForUpdates: "desktop-next:v1:check-for-updates",
  downloadUpdate: "desktop-next:v1:download-update",
  installUpdate: "desktop-next:v1:install-update",
  restartToInstallUpdate: "desktop-next:v1:restart-to-install-update",
  updateProgress: "desktop-next:v1:update-progress",
  getSystemInfo: "desktop-next:v1:get-system-info",
  getStorageInfo: "desktop-next:v1:get-storage-info",
  openStorageDirectory: "desktop-next:v1:open-storage-directory",
  calculateStorageUsage: "desktop-next:v1:calculate-storage-usage",
  getAppSettings: "desktop-next:v1:get-app-settings",
  setTheme: "desktop-next:v1:set-theme",
  setContentZoom: "desktop-next:v1:set-content-zoom",
  setNotificationSettings: "desktop-next:v1:set-notification-settings",
  openNotificationSettings: "desktop-next:v1:open-notification-settings",
  setShortcutSettings: "desktop-next:v1:set-shortcut-settings",
  setShortcutRecording: "desktop-next:v1:set-shortcut-recording",
  openSettings: "desktop-next:v1:open-settings",
  requestSignOut: "desktop-next:v1:request-sign-out",
  requestQuit: "desktop-next:v1:request-quit",
  windowQuit: "desktop-next:v1:window-quit",
  windowGetState: "desktop-next:v1:window-get-state",
  windowMinimize: "desktop-next:v1:window-minimize",
  windowToggleMaximize: "desktop-next:v1:window-toggle-maximize",
  windowClose: "desktop-next:v1:window-close",
  windowMaximizedChanged: "desktop-next:v1:window-maximized-changed",
  playMessageSound: "desktop-next:v1:play-message-sound",
  openMessageNotification: "desktop-next:v1:open-message-notification",
  setActiveConversation: "desktop-next:v1:set-active-conversation",
  setUnreadAttention: "desktop-next:v1:set-unread-attention",
} as const

export function isSafeWebUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 2048) return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

export type SdkDesktopStatus = {
  tray: boolean
  keep: boolean
  blocked: boolean
  suspended: boolean
}
export const SDK_DESKTOP_STATUS = "desktop-sdk:v1:desktop-status"
export type DesktopBridge = {
  readonly documents: {
    open(
      input: import("../../../shared/document-workspace").DocumentWorkspaceTarget & {
        targetId: string
        bounds: { x: number; y: number; width: number; height: number }
      },
    ): Promise<AuthResult<null>>
    layout(input: {
      targetId: string
      bounds: { x: number; y: number; width: number; height: number } | null
    }): Promise<AuthResult<null>>
    onOpenFailed(callback: (failure: { targetId: string; message: string }) => void): () => void
  }
  readonly rtcSystem: {
    sync(value: import("./rtc-system").DesktopRTCSystemState): Promise<AuthResult<null>>
    clear(targetId: string, controllerId: string): Promise<AuthResult<null>>
    onAction(callback: (value: import("./rtc-system").DesktopRTCAction) => void): () => void
  }

  readonly chatTools?: import("./sdk-tools").ChatTools
  readonly sdkPrimary?: boolean
  readonly sdkDesktop?: { status(): Promise<AuthResult<SdkDesktopStatus>> }
  readonly reader?: import("./sdk-chat").ReadBridge
  readonly writer?: import("./sdk-compose").WriteBridge
  readonly sdkMedia?: import("./sdk-media").SdkMediaBridge
  readonly sdkOffice?: import("./sdk-office").OfficeBridge
  readonly taskWindows: import("./task-window").TaskWindowOpener
  readonly auth: AuthBridge
  readonly accountData: AccountDataBridge
  readonly media: MediaBridge
  openHomepage(): Promise<AuthResult<null>>
  openMeeting(input: {
    targetId: string
    path?: string
    params?: Record<string, string>
  }): Promise<AuthResult<null>>
  meetingPreferences(input: {
    targetId: string
    change?: Partial<MeetingNotificationPreferences>
  }): Promise<AuthResult<MeetingNotificationPreferences>>
  captureScreenshot(): Promise<AuthResult<null>>
  recordScreen(input: {
    targetId: string
    conversationId: string
  }): Promise<AuthResult<SelectedMessageMedia | null>>
  stopScreenRecording(token: string): Promise<AuthResult<null>>
  onScreenCaptureChanged(callback: (state: ScreenCaptureState) => void): () => void
  openExternalLink(url: string): Promise<AuthResult<null>>
  openWebLink(url: string): Promise<AuthResult<null>>
  copyText(text: string): Promise<AuthResult<null>>
  editComposer(action: "copy" | "cut" | "paste" | "delete"): Promise<AuthResult<null>>
  checkForUpdates(): Promise<AuthResult<UpdateInfo>>
  downloadUpdate(): Promise<AuthResult<null>>
  installUpdate(): Promise<AuthResult<null>>
  restartToInstallUpdate(): Promise<AuthResult<null>>
  onUpdateProgress(callback: (value: UpdateProgress) => void): () => void
  getSystemInfo(): Promise<AuthResult<SystemInfo>>
  getStorageInfo(): Promise<AuthResult<StorageInfo>>
  openStorageDirectory(): Promise<AuthResult<null>>
  calculateStorageUsage(): Promise<AuthResult<StorageUsage>>
  getAppSettings(): Promise<AuthResult<AppSettings>>
  setTheme(theme: ThemePreference): Promise<AuthResult<null>>
  setContentZoom(zoom: ContentZoom): Promise<AuthResult<null>>
  setNotificationSettings(settings: NotificationSettings): Promise<AuthResult<null>>
  openNotificationSettings(): Promise<AuthResult<null>>
  setActiveConversation(input: {
    targetId: string
    conversationId: string | null
  }): Promise<AuthResult<null>>
  setUnreadAttention(input: { targetId: string; unreadCount: number }): Promise<AuthResult<null>>
  setShortcutSettings(settings: ShortcutSettings): Promise<AuthResult<null>>
  setShortcutRecording(recording: boolean): Promise<AuthResult<null>>
  onOpenSettings(callback: () => void): () => void
  onRequestSignOut(callback: () => void): () => void
  onRequestQuit(callback: () => void): () => void
  onPlayMessageSound(callback: () => void): () => void
  onOpenMessageNotification(
    callback: (event: { targetId: string; conversationId: string; messageId: string }) => void,
  ): () => void
  readonly windowControls: {
    readonly platform: DesktopPlatform
    getMaximized(): Promise<boolean>
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    quit(): Promise<void>
    onMaximizedChange(callback: (maximized: boolean) => void): () => void
  }
}

export type MeetingNotificationPreferences = {
  receive_calls: "members" | "friends" | "nobody"
  do_not_disturb: boolean
  device_ring_enabled: boolean
}
