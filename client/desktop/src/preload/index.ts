import { RTC_SYSTEM_CHANNELS, type DesktopRTCAction } from "../shared/rtc-system"
import { contextBridge, ipcRenderer, webUtils } from "electron"
import { READ_CHANNELS, type ReadBridge } from "../shared/sdk-chat"
import { CHAT_TOOLS, type ChatTools } from "../shared/sdk-tools"
import { OFFICE, type OfficeBridge } from "../shared/sdk-office"
import { WRITE_CHANNELS, type WriteBridge } from "../shared/sdk-compose"
import { MEDIA_SDK, type SdkMediaBridge } from "../shared/sdk-media"
import { ACCOUNT_DATA_CHANNELS, type AccountDataChangedEvent, type CallMediaEffect } from "../shared/account-data"
import {
  DESKTOP_CHANNELS,
  SDK_DESKTOP_STATUS,
  type DesktopBridge,
  type ScreenCaptureState,
  type UpdateProgress,
} from "../shared/desktop"
import { AUTH_CHANNELS, SDK_ACCOUNT_CHANNELS, type AccountBridge } from "../shared/auth"
import { MEDIA_CHANNELS, type MediaDownloadProgress } from "../shared/media"
import {
  TASK_WINDOW_CHANNELS,
  type TaskWindowBridge,
  type TaskWindowChange,
} from "../shared/task-window"
import { createSubscriptionMultiplexer } from "./subscription-multiplexer"
import { TRAY_UNREAD, type TrayUnreadBridge } from "../shared/tray-unread"

const platform =
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux"

function subscribe<T>(channel: string, callback: (value: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(channel, listener)
  ipcRenderer.send(DESKTOP_CHANNELS.rendererReady, channel, true)
  return () => {
    ipcRenderer.removeListener(channel, listener)
    if (ipcRenderer.listenerCount(channel) === 0) {
      ipcRenderer.send(DESKTOP_CHANNELS.rendererReady, channel, false)
    }
  }
}

const subscribeAccountDataChanged = createSubscriptionMultiplexer<AccountDataChangedEvent>(
  (dispatch) => subscribe(ACCOUNT_DATA_CHANNELS.changed, dispatch),
)

const bridge: DesktopBridge = {
  openMeeting: (input) => ipcRenderer.invoke(DESKTOP_CHANNELS.openMeeting, input),
  meetingPreferences: (input) => ipcRenderer.invoke(DESKTOP_CHANNELS.meetingPreferences, input),
  documents: {
    open: (input) => ipcRenderer.invoke(DESKTOP_CHANNELS.openDocuments, input),
    layout: (input) => ipcRenderer.invoke(DESKTOP_CHANNELS.layoutDocuments, input),
    onOpenFailed: (callback) => subscribe(DESKTOP_CHANNELS.documentOpenFailed, callback),
  },
  rtcSystem: {
    sync: (value) => ipcRenderer.invoke(RTC_SYSTEM_CHANNELS.sync, value),
    clear: (targetId, controllerId) =>
      ipcRenderer.invoke(RTC_SYSTEM_CHANNELS.clear, { targetId, controllerId }),
    onAction: (callback) => subscribe<DesktopRTCAction>(RTC_SYSTEM_CHANNELS.action, callback),
  },
  taskWindows: {
    open: (input) => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.open, input),
    notifyChanged: (change) => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.notifyChanged, change),
    onChanged: (callback) => subscribe<TaskWindowChange>(TASK_WINDOW_CHANNELS.changed, callback),
  },
  openHomepage: () => ipcRenderer.invoke(DESKTOP_CHANNELS.openHomepage),
  openExternalLink: (url) => ipcRenderer.invoke(DESKTOP_CHANNELS.openExternalLink, url),
  openWebLink: (url) => ipcRenderer.invoke(DESKTOP_CHANNELS.openWebLink, url),
  copyText: (text) => ipcRenderer.invoke(DESKTOP_CHANNELS.copyText, text),
  editComposer: (action) => ipcRenderer.invoke(DESKTOP_CHANNELS.editComposer, action),
  captureScreenshot: () => ipcRenderer.invoke(DESKTOP_CHANNELS.captureScreenshot),
  recordScreen: ({ targetId, conversationId }) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.recordScreen, { targetId, conversationId }),
  stopScreenRecording: (token) => ipcRenderer.invoke(DESKTOP_CHANNELS.stopScreenRecording, token),
  onScreenCaptureChanged: (callback) =>
    subscribe<ScreenCaptureState>(DESKTOP_CHANNELS.screenCaptureChanged, callback),
  checkForUpdates: () => ipcRenderer.invoke(DESKTOP_CHANNELS.checkForUpdates),
  downloadUpdate: () => ipcRenderer.invoke(DESKTOP_CHANNELS.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(DESKTOP_CHANNELS.installUpdate),
  restartToInstallUpdate: () => ipcRenderer.invoke(DESKTOP_CHANNELS.restartToInstallUpdate),
  onUpdateProgress: (callback) =>
    subscribe<UpdateProgress>(DESKTOP_CHANNELS.updateProgress, callback),
  getSystemInfo: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getSystemInfo),
  getStorageInfo: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getStorageInfo),
  openStorageDirectory: () => ipcRenderer.invoke(DESKTOP_CHANNELS.openStorageDirectory),
  calculateStorageUsage: () => ipcRenderer.invoke(DESKTOP_CHANNELS.calculateStorageUsage),
  getAppSettings: () => ipcRenderer.invoke(DESKTOP_CHANNELS.getAppSettings),
  setTheme: (theme) => ipcRenderer.invoke(DESKTOP_CHANNELS.setTheme, theme),
  setContentZoom: (zoom) => ipcRenderer.invoke(DESKTOP_CHANNELS.setContentZoom, zoom),
  setNotificationSettings: (settings) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setNotificationSettings, settings),
  openNotificationSettings: () => ipcRenderer.invoke(DESKTOP_CHANNELS.openNotificationSettings),
  setActiveConversation: (input) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setActiveConversation, input),
  setUnreadAttention: (input) => ipcRenderer.invoke(DESKTOP_CHANNELS.setUnreadAttention, input),
  setShortcutSettings: (settings) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setShortcutSettings, settings),
  setShortcutRecording: (recording) =>
    ipcRenderer.invoke(DESKTOP_CHANNELS.setShortcutRecording, recording),
  onOpenSettings: (callback) => subscribe(DESKTOP_CHANNELS.openSettings, callback),
  onRequestSignOut: (callback) => subscribe(DESKTOP_CHANNELS.requestSignOut, callback),
  onRequestQuit: (callback) => subscribe(DESKTOP_CHANNELS.requestQuit, callback),
  onPlayMessageSound: (callback) => subscribe(DESKTOP_CHANNELS.playMessageSound, callback),
  onOpenMessageNotification: (callback) =>
    subscribe(DESKTOP_CHANNELS.openMessageNotification, callback),
  windowControls: {
    platform,
    getMaximized: () => ipcRenderer.invoke(DESKTOP_CHANNELS.windowGetState),
    minimize: () => ipcRenderer.invoke(DESKTOP_CHANNELS.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(DESKTOP_CHANNELS.windowToggleMaximize),
    close: () => ipcRenderer.invoke(DESKTOP_CHANNELS.windowClose),
    quit: () => ipcRenderer.invoke(DESKTOP_CHANNELS.windowQuit),
    onMaximizedChange: (callback) => subscribe(DESKTOP_CHANNELS.windowMaximizedChanged, callback),
  },
  media: {
    ensureCached: (input) => ipcRenderer.invoke(MEDIA_CHANNELS.ensureCached, input),
    checkCached: (input) => ipcRenderer.invoke(MEDIA_CHANNELS.checkCached, input),
    revealCached: (input) => ipcRenderer.invoke(MEDIA_CHANNELS.revealCached, input),
    copyImage: (input) => ipcRenderer.invoke(MEDIA_CHANNELS.copyImage, input),
    openPreview: (input) => ipcRenderer.invoke(MEDIA_CHANNELS.openPreview, input),
    onDownloadProgress: (callback) =>
      subscribe<MediaDownloadProgress>(MEDIA_CHANNELS.downloadProgress, callback),
  },
  accountData: {
    initialize: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.initialize, targetId),
    leaveRealtime: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.leaveRealtime, targetId),
    getSyncState: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getSyncState, targetId),
    retryRealtime: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.retryRealtime, targetId),
    refreshAll: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.refreshAll, targetId),
    rtc: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.rtc, input),
    getProfile: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getProfile, targetId),
    updateProfile: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.updateProfile, input),
    uploadProfileAvatar: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.uploadProfileAvatar, input),
    searchLocal: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.searchLocal, input),
    listConversations: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listConversations, input),
    openTopicConversation: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.openTopicConversation, input),
    listLocalTopics: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listLocalTopics, input),
    listLocalAttachments: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listLocalAttachments, input),
    getLocalMessageContext: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getLocalMessageContext, input),
    listLocalMessagesAfter: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listLocalMessagesAfter, input),
    refreshGroupProfile: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.refreshGroupProfile, input),
    getConversationInfo: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getConversationInfo, input),
    addGroupMembers: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.addGroupMembers, input),
    manageGroup: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.manageGroup, input),
    uploadGroupAvatar: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.uploadGroupAvatar, input),
    listBindableProjects: (targetId) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listBindableProjects, targetId),
    listProjects: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listProjects, targetId),
    createProject: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.createProject, input),
    listProjectTasks: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listProjectTasks, input),
    getProjectTask: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getProjectTask, input),
    createProjectTask: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.createProjectTask, input),
    updateProjectTask: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.updateProjectTask, input),
    deleteProjectTask: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.deleteProjectTask, input),
    listProjectMembers: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listProjectMembers, input),
    listProjectTaskAssignees: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listProjectTaskAssignees, input),
    listProjectTaskActivities: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listProjectTaskActivities, input),
    addProjectTaskComment: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.addProjectTaskComment, input),
    uploadProjectTaskImage: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.uploadProjectTaskImage, input),
    readProjectTaskImage: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.readProjectTaskImage, input),
    bindConversationProject: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.bindConversationProject, input),
    archiveTopic: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.archiveTopic, input),
    markConversationRead: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.markConversationRead, input),
    createGroupConversation: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.createGroupConversation, input),
    setConversationPinned: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.setConversationPinned, input),
    setConversationMuted: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.setConversationMuted, input),
    dismissConversation: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.dismissConversation, input),
    listMessages: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listMessages, input),
    loadBeforeMessages: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.loadBeforeMessages, input),
    sendTextMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendTextMessage, input),
    sendRichMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendRichMessage, input),
    selectMessageFile: (targetId) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.selectMessageFile, targetId),
    importMessageFile: async ({ targetId, file }) => {
      let filePath = ""
      try {
        filePath = webUtils.getPathForFile(file)
      } catch {
        // Clipboard images can be generated in memory without a backing file.
      }
      return ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.importMessageFile, {
        targetId,
        path: filePath,
        name: file.name,
        contentType: file.type,
        sizeBytes: file.size,
        bytes: !filePath && file.size <= 20 * 1024 * 1024 ? await file.arrayBuffer() : undefined,
      })
    },
    releaseMessageFile: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.releaseMessageFile, input),
    selectMessageMedia: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.selectMessageMedia, input),
    sendFileMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendFileMessage, input),
    sendImageMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendImageMessage, input),
    sendVideoMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendVideoMessage, input),
    retryMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.retryMessage, input),
    forwardMessages: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.forwardMessages, input),
    createMessageTopic: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.createMessageTopic, input),
    revokeMessage: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.revokeMessage, input),
    sendConversationStatus: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.sendConversationStatus, input),
    setMessageReaction: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.setMessageReaction, input),
    submitChoiceResponse: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.submitChoiceResponse, input),
    listMessageReactionUsers: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.listMessageReactionUsers, input),
    resolveUserNames: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.resolveUserNames, input),
    resolveContact: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.resolveContact, input),
    getContacts: (targetId) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getContacts, targetId),
    refreshContacts: (targetId) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.refreshContacts, targetId),
    openContactConversation: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.openContactConversation, input),
    createClientApp: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.createClientApp, input),
    getClientApp: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getClientApp, input),
    updateClientApp: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.updateClientApp, input),
    deleteClientApp: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.deleteClientApp, input),
    regenerateClientAppSecret: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.regenerateClientAppSecret, input),
    selectClientAppAvatar: (targetId) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.selectClientAppAvatar, targetId),
    uploadClientAppAvatar: (input) =>
      ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.uploadClientAppAvatar, input),
    getAvatar: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.getAvatar, input),
    invalidateAvatar: (input) => ipcRenderer.invoke(ACCOUNT_DATA_CHANNELS.invalidateAvatar, input),
    onSyncStateChange: (callback) => subscribe(ACCOUNT_DATA_CHANNELS.syncStateChanged, callback),
    onChanged: subscribeAccountDataChanged,
    onCallMedia: (callback) => subscribe<CallMediaEffect>(ACCOUNT_DATA_CHANNELS.callMedia, callback),
    onConversationPresenceChanged: (callback) =>
      subscribe(ACCOUNT_DATA_CHANNELS.conversationPresenceChanged, callback),
  },
  auth: {
    getInfo: (targetId) => ipcRenderer.invoke(AUTH_CHANNELS.getInfo, targetId),
    getServer: () => ipcRenderer.invoke(AUTH_CHANNELS.getServer),
    getServers: () => ipcRenderer.invoke(AUTH_CHANNELS.getServers),
    restoreLastSession: () => ipcRenderer.invoke(AUTH_CHANNELS.restoreLastSession),
    saveServer: (input) => ipcRenderer.invoke(AUTH_CHANNELS.saveServer, input),
    deleteServer: (id) => ipcRenderer.invoke(AUTH_CHANNELS.deleteServer, id),
    checkServer: (id) => ipcRenderer.invoke(AUTH_CHANNELS.checkServer, id),
    checkServers: () => ipcRenderer.invoke(AUTH_CHANNELS.checkServers),
    connect: (input) => ipcRenderer.invoke(AUTH_CHANNELS.connect, input),
    signIn: (input) => ipcRenderer.invoke(AUTH_CHANNELS.signIn, input),
    signInThirdParty: (input) => ipcRenderer.invoke(AUTH_CHANNELS.signInThirdParty, input),
    sendCode: (input) => ipcRenderer.invoke(AUTH_CHANNELS.sendCode, input),
    signOut: (targetId) => ipcRenderer.invoke(AUTH_CHANNELS.signOut, targetId),
  },
}

const taskWindowBridge: TaskWindowBridge = {
  initialize: () => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.initialize),
  notifyChanged: () => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.notifyChanged),
  getTheme: () => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.getTheme),
  editText: (action) => ipcRenderer.invoke(TASK_WINDOW_CHANNELS.editText, action),
  onThemeChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, theme: Parameters<typeof callback>[0]) =>
      callback(theme)
    ipcRenderer.on(TASK_WINDOW_CHANNELS.themeChanged, listener)
    return () => ipcRenderer.removeListener(TASK_WINDOW_CHANNELS.themeChanged, listener)
  },
  windowControls: {
    platform,
    getMaximized: bridge.windowControls.getMaximized,
    minimize: bridge.windowControls.minimize,
    toggleMaximize: bridge.windowControls.toggleMaximize,
    close: bridge.windowControls.close,
    onMaximizedChange: bridge.windowControls.onMaximizedChange,
  },
  accountData: {
    getProjectTask: bridge.accountData.getProjectTask,
    createProjectTask: bridge.accountData.createProjectTask,
    updateProjectTask: bridge.accountData.updateProjectTask,
    deleteProjectTask: bridge.accountData.deleteProjectTask,
    listProjectMembers: bridge.accountData.listProjectMembers,
    listProjectTaskAssignees: bridge.accountData.listProjectTaskAssignees,
    listProjectTaskActivities: bridge.accountData.listProjectTaskActivities,
    addProjectTaskComment: bridge.accountData.addProjectTaskComment,
    uploadProjectTaskImage: bridge.accountData.uploadProjectTaskImage,
    readProjectTaskImage: bridge.accountData.readProjectTaskImage,
    resolveUserNames: bridge.accountData.resolveUserNames,
    listConversations: bridge.accountData.listConversations,
    getContacts: bridge.accountData.getContacts,
    openContactConversation: bridge.accountData.openContactConversation,
    sendRichMessage: bridge.accountData.sendRichMessage,
  },
}

declare const __SDK_ACCOUNTS__: boolean
if (process.platform === "win32" && process.argv.includes("--sdk-tray-unread")) {
  const tray: TrayUnreadBridge = {
    subscribe(callback) {
      const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) =>
        callback(state)
      ipcRenderer.on(TRAY_UNREAD.state, listener)
      ipcRenderer.send(TRAY_UNREAD.ready)
      return () => ipcRenderer.removeListener(TRAY_UNREAD.state, listener)
    },
    open: (key) => ipcRenderer.send(TRAY_UNREAD.open, key),
    silence: () => ipcRenderer.send(TRAY_UNREAD.silence),
    avatar: (key) => ipcRenderer.invoke(TRAY_UNREAD.avatar, key),
  }
  contextBridge.exposeInMainWorld("trayUnread", tray)
} else if (
  typeof __SDK_ACCOUNTS__ !== "undefined" &&
  __SDK_ACCOUNTS__ &&
  process.argv.includes("--sdk-task-window")
) {
  contextBridge.exposeInMainWorld("taskWindow", taskWindowBridge)
  if (process.argv.includes("--sdk-project-panel"))
    contextBridge.exposeInMainWorld("desktop", {
      taskWindows: bridge.taskWindows,
      accountData: {
        listProjectTasks: bridge.accountData.listProjectTasks,
        listProjectTaskAssignees: bridge.accountData.listProjectTaskAssignees,
        resolveUserNames: bridge.accountData.resolveUserNames,
        updateProjectTask: bridge.accountData.updateProjectTask,
        getAvatar: bridge.accountData.getAvatar,
        onChanged: bridge.accountData.onChanged,
      },
    })
} else if (typeof __SDK_ACCOUNTS__ !== "undefined" && __SDK_ACCOUNTS__) {
  const accounts: AccountBridge = {
    cancelThirdParty: (id) => ipcRenderer.invoke(SDK_ACCOUNT_CHANNELS.cancelThirdParty, id),
    list: () => ipcRenderer.invoke(SDK_ACCOUNT_CHANNELS.list),
    switchTo: (input) => ipcRenderer.invoke(SDK_ACCOUNT_CHANNELS.switchTo, input),
    onEnded: (callback) => subscribe(SDK_ACCOUNT_CHANNELS.ended, callback),
  }
  const reader: ReadBridge = {
    start: (scope) => ipcRenderer.invoke(READ_CHANNELS.start, scope),
    stop: (scope) => ipcRenderer.invoke(READ_CHANNELS.stop, scope),
    select: (query) => ipcRenderer.invoke(READ_CHANNELS.select, query),
    move: (input) => ipcRenderer.invoke(READ_CHANNELS.move, input),
    deselect: (input) => ipcRenderer.invoke(READ_CHANNELS.deselect, input),
    search: (query) => ipcRenderer.invoke(READ_CHANNELS.search, query),
    onChanged: (callback) => subscribe(READ_CHANNELS.changed, callback),
  }
  let writer: WriteBridge | undefined
  let sdkMedia: SdkMediaBridge | undefined
  let sdkOffice: OfficeBridge | undefined
  let chatTools: ChatTools | undefined
  if (process.argv.includes("--sdk-compose-enabled")) {
    let frozen = false
    const pending = new Set<Promise<boolean>>()
    function write(channel: string, input: unknown) {
      if (frozen)
        return Promise.resolve({
          ok: false as const,
          error: { code: "closed", message: "正在关闭窗口" },
        })
      const result = ipcRenderer.invoke(channel, input)
      // 业务提交由 Main 统一等待；本次握手只需确认关闭前已发出的草稿编辑。
      if (channel !== WRITE_CHANNELS.edit && channel !== WRITE_CHANNELS.flush) return result
      const record = result.then(
        (value) => value.ok === true,
        () => false,
      )
      pending.add(record)
      void record.then(() => pending.delete(record))
      return result
    }
    ipcRenderer.on(WRITE_CHANNELS.draining, (_event, nonce) => {
      frozen = true
      void Promise.all([...pending]).then((results) =>
        ipcRenderer.send(WRITE_CHANNELS.drained, nonce, results.every(Boolean)),
      )
    })
    writer = {
      edit: (input) => write(WRITE_CHANNELS.edit, input),
      quote: (input) => write(WRITE_CHANNELS.quote, input),
      submit: (input) => write(WRITE_CHANNELS.submit, input),
      resolve: (input) => write(WRITE_CHANNELS.resolve, input),
      retry: (input) => write(WRITE_CHANNELS.retry, input),
      deleteFailed: (input) => write(WRITE_CHANNELS.deleteFailed, input),
      read: (input) => ipcRenderer.invoke(WRITE_CHANNELS.read, input),
      flush: (input) => write(WRITE_CHANNELS.flush, input),
      members: (input) => ipcRenderer.invoke(WRITE_CHANNELS.members, input),
      revoke: (input) => write(WRITE_CHANNELS.revoke, input),
      reedit: (input) => write(WRITE_CHANNELS.reedit, input),
      react: (input) => write(WRITE_CHANNELS.react, input),
      vote: (input) => write(WRITE_CHANNELS.vote, input),
      forward: (input) => write(WRITE_CHANNELS.forward, input),
      topic: (input) => write(WRITE_CHANNELS.topic, input),
      cards: (input) => ipcRenderer.invoke(WRITE_CHANNELS.cards, input),
      rich: (input) => write(WRITE_CHANNELS.rich, input),
    }
    chatTools = {
      manage: (input) => write(CHAT_TOOLS.manage, input),
      hidden: (input) => ipcRenderer.invoke(CHAT_TOOLS.hidden, input),
      history: (input) => ipcRenderer.invoke(CHAT_TOOLS.history, input),
      localTopics: (input) => ipcRenderer.invoke(CHAT_TOOLS.localTopics, input),
      localAttachments: (input) => ipcRenderer.invoke(CHAT_TOOLS.localAttachments, input),
      selectTopic: (input) => ipcRenderer.invoke(CHAT_TOOLS.selectTopic, input),
      typing: (input) => ipcRenderer.invoke(CHAT_TOOLS.typing, input),
      reactionUsers: (input) => ipcRenderer.invoke(CHAT_TOOLS.reactionUsers, input),
      stickerList: (input) => ipcRenderer.invoke(CHAT_TOOLS.stickerList, input),
      stickerImage: (input) => ipcRenderer.invoke(CHAT_TOOLS.stickerImage, input),
      stickerEdit: (input) => write(CHAT_TOOLS.stickerEdit, input),
      sendSticker: (input) => write(CHAT_TOOLS.sendSticker, input),
      usage: (input) => ipcRenderer.invoke(CHAT_TOOLS.usage, input),
      retryConnection: (input) => ipcRenderer.invoke(CHAT_TOOLS.retryConnection, input),
    }
    sdkOffice = {
      searchCloud: (input) => ipcRenderer.invoke(OFFICE.searchCloud, input),
      cancelCloudSearch: (input) => ipcRenderer.invoke(OFFICE.cancelCloudSearch, input),
      shareContact: (input) => write(OFFICE.shareContact, input),
      projectCover: (input) => ipcRenderer.invoke(OFFICE.projectCover, input),
      cancelCover: (input) => ipcRenderer.invoke(OFFICE.cancelCover, input),
      setPresence: (input) => ipcRenderer.invoke(OFFICE.setPresence, input),
      onPresence: (fn) => subscribe(OFFICE.presence, fn),
      directory: (input) => ipcRenderer.invoke(OFFICE.directory, input),
      open: (input) => write(OFFICE.open, input),
      group: (input) => ipcRenderer.invoke(OFFICE.group, input),
      createGroup: (input) => write(OFFICE.createGroup, input),
      editGroup: (input) => write(OFFICE.editGroup, input),
      owned: (input) => ipcRenderer.invoke(OFFICE.owned, input),
      editApp: (input) => write(OFFICE.editApp, input),
      secret: (input) => write(OFFICE.secret, input),
      avatar: (input) => write(OFFICE.avatar, input),
      linked: (input) => ipcRenderer.invoke(OFFICE.linked, input),
      bind: (input) => write(OFFICE.bind, input),
      onChanged: (fn) => subscribe(OFFICE.changed, fn),
    }
    sdkMedia = {
      acquire: (input) => ipcRenderer.invoke(MEDIA_SDK.acquire, input),
      release: (input) => ipcRenderer.invoke(MEDIA_SDK.release, input),
      preview: (input) => ipcRenderer.invoke(MEDIA_SDK.preview, input),
      previewAvatar: (input) => ipcRenderer.invoke(MEDIA_SDK.previewAvatar, input),
      copyImage: (input) => ipcRenderer.invoke(MEDIA_SDK.copyImage, input),
      save: (input) => ipcRenderer.invoke(MEDIA_SDK.save, input),
      saved: (input) => ipcRenderer.invoke(MEDIA_SDK.saved, input),
      reveal: (input) => ipcRenderer.invoke(MEDIA_SDK.reveal, input),
      onSaved: createSubscriptionMultiplexer<string[]>((dispatch) =>
        subscribe(MEDIA_SDK.savedChanged, dispatch),
      ),
      clear: (input) => ipcRenderer.invoke(MEDIA_SDK.clear, input),
      choose: (input) => ipcRenderer.invoke(MEDIA_SDK.choose, input),
      importBytes: (input) => ipcRenderer.invoke(MEDIA_SDK.importBytes, input),
      discard: (input) => ipcRenderer.invoke(MEDIA_SDK.discard, input),
      saveOriginal: (input) => ipcRenderer.invoke(MEDIA_SDK.saveOriginal, input),
      send: (input) => write(MEDIA_SDK.send, input),
      capabilities: () => ipcRenderer.invoke(MEDIA_SDK.capabilities),
      capture: (input) => ipcRenderer.invoke(MEDIA_SDK.capture, input),
      record: (input) => ipcRenderer.invoke(MEDIA_SDK.record, input),
      stop: (input) => ipcRenderer.invoke(MEDIA_SDK.stop, input),
      microphone: (input) =>
        navigator.userActivation.isActive
          ? ipcRenderer.invoke(MEDIA_SDK.microphone, input)
          : Promise.resolve({ ok: true, data: null }),
      voiceStream: (input) => ipcRenderer.invoke(MEDIA_SDK.voiceStream, input),
      onTranscript: (fn) => subscribe(MEDIA_SDK.transcript, fn),
      onCapture: (fn) => subscribe(MEDIA_SDK.captureState, fn),
      onRecordShortcut: (fn) => subscribe(MEDIA_SDK.recordShortcut, fn),
      onInterrupt: (fn) => subscribe(MEDIA_SDK.interrupt, fn),
      onProgress: (fn) => subscribe(MEDIA_SDK.progress, fn),
    }
  }
  // 正式版和只读候选都不能通过这个入口启用收发。
  contextBridge.exposeInMainWorld("desktop", {
    sdkPrimary: process.argv.includes("--sdk-primary"),
    ...(process.argv.includes("--sdk-desktop-services")
      ? {
          getSystemInfo: bridge.getSystemInfo,
          getStorageInfo: bridge.getStorageInfo,
          openStorageDirectory: bridge.openStorageDirectory,
          calculateStorageUsage: bridge.calculateStorageUsage,
          setShortcutSettings: bridge.setShortcutSettings,
          setShortcutRecording: bridge.setShortcutRecording,
          openNotificationSettings: bridge.openNotificationSettings,
          openExternalLink: bridge.openExternalLink,
          openWebLink: bridge.openWebLink,
          copyText: bridge.copyText,
          editComposer: bridge.editComposer,
          checkForUpdates: bridge.checkForUpdates,
          downloadUpdate: bridge.downloadUpdate,
          installUpdate: bridge.installUpdate,
          restartToInstallUpdate: bridge.restartToInstallUpdate,
        }
      : {}),
    ...(writer ? { writer } : {}),
    ...(chatTools ? { chatTools } : {}),
    ...(sdkMedia ? { sdkMedia } : {}),
    ...(sdkOffice
      ? {
          sdkOffice,
          taskWindows: bridge.taskWindows,
          openMeeting: bridge.openMeeting,
          meetingPreferences: bridge.meetingPreferences,
        }
      : {}),
    reader,
    auth: { ...bridge.auth, accounts },
    accountData: {
      ...(sdkOffice
        ? {
            listProjects: bridge.accountData.listProjects,
            getContacts: (targetId: string) => sdkOffice!.directory({ targetId, refresh: false }),
            refreshContacts: (targetId: string) =>
              sdkOffice!.directory({ targetId, refresh: true }),
            searchLocal: bridge.accountData.searchLocal,
            createProject: bridge.accountData.createProject,
            listProjectTasks: bridge.accountData.listProjectTasks,
            listProjectTaskAssignees: bridge.accountData.listProjectTaskAssignees,
            resolveUserNames: bridge.accountData.resolveUserNames,
            updateProjectTask: bridge.accountData.updateProjectTask,
          }
        : {}),
      ...(sdkOffice
        ? {
            rtc: bridge.accountData.rtc,
            onCallMedia: bridge.accountData.onCallMedia,
            getProfile: bridge.accountData.getProfile,
            updateProfile: bridge.accountData.updateProfile,
            uploadProfileAvatar: bridge.accountData.uploadProfileAvatar,
            getAvatar: bridge.accountData.getAvatar,
            invalidateAvatar: bridge.accountData.invalidateAvatar,
            onChanged: bridge.accountData.onChanged,
          }
        : {}),
      initialize: bridge.accountData.initialize,
      leaveRealtime: bridge.accountData.leaveRealtime,
    },
    windowControls: bridge.windowControls,
    openHomepage: bridge.openHomepage,
    getAppSettings: bridge.getAppSettings,
    ...(sdkOffice
      ? {
          sdkDesktop: { status: () => ipcRenderer.invoke(SDK_DESKTOP_STATUS) },
          setNotificationSettings: bridge.setNotificationSettings,
        }
      : {}),
    setTheme: bridge.setTheme,
    setContentZoom: bridge.setContentZoom,
    onOpenSettings: bridge.onOpenSettings,
    onRequestQuit: bridge.onRequestQuit,
    onRequestSignOut: bridge.onRequestSignOut,
    onOpenMessageNotification: bridge.onOpenMessageNotification,
    onPlayMessageSound: bridge.onPlayMessageSound,
    onUpdateProgress: bridge.onUpdateProgress,
  })
} else {
  contextBridge.exposeInMainWorld("desktop", bridge)
  contextBridge.exposeInMainWorld("taskWindow", taskWindowBridge)
}
