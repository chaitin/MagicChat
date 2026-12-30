import { app, type BrowserWindow } from "electron"
import { join } from "node:path"
import { DocumentWorkspace } from "../document-workspace"
import { MeetingWindow } from "../meeting-window"
import { MeetingSettingsView } from "../meeting-settings-view"
import { DESKTOP_CHANNELS, type MeetingNotificationPreferences } from "../../shared/desktop"
import { ACCOUNT_DATA_CHANNELS, type RTCRequestInput } from "../../shared/account-data"
import { AuthFailure, isRecord } from "../../shared/auth"
import type { Accounts, Register } from "./office-host"
import {
  documentWorkspacePath,
  type DocumentWorkspaceTarget,
} from "../../../../shared/document-workspace"

export function installIntegrations(
  accounts: Accounts,
  main: () => BrowserWindow | null,
  handle: Register,
) {
  const theme = () => accounts.getAppSettings().then((settings) => settings.theme)
  const documents = new DocumentWorkspace(
    main,
    join(__dirname, "../preload/documentWorkspace.cjs"),
    theme,
  )
  const meetings = new MeetingWindow(theme)
  const preferences = new MeetingSettingsView()
  function credentials(targetId: string) {
    const scope = accounts.workspace(targetId)
    const { client } = scope
    const assertCurrent = async () => scope.check()
    return {
      targetId,
      userId: scope.userId,
      serverUrl: scope.serverUrl,
      assertCurrent,
      workspace: () => client.documents.workspace(),
      reauthenticate: (authorizeUrl: string, transaction: string, signal: AbortSignal) =>
        client.documents.reauthenticate({ authorizeUrl, transaction }, { signal }),
      bootstrap: (authorizeUrl: string, transaction: string, issuer: string) =>
        client.identity.bootstrap({ authorizeUrl, transaction, issuer }),
      launch: () => client.meetings.launch(),
      openMeeting: (path?: string, params?: Record<string, string>) =>
        client.meetings.open({ path, params }),
    }
  }
  function input(raw: unknown) {
    if (!isRecord(raw) || typeof raw.targetId !== "string")
      throw new AuthFailure("invalid_request", "请求无效")
    accounts.workspace(raw.targetId).check()
    return raw as Record<string, unknown> & { targetId: string }
  }
  handle(ACCOUNT_DATA_CHANNELS.rtc, async (raw) => {
    const { targetId, path, method } = input(raw) as unknown as RTCRequestInput
    const scope = accounts.workspace(targetId)
    if (method !== "GET") throw new AuthFailure("invalid_request", "会议入口只支持读取")
    if (path === "/rtc/launch") {
      const configuration = await scope.client.meetings.launch()
      scope.check()
      meetings.rememberConfiguration(targetId, configuration)
      return configuration
    }
    if (/^\/rtc\/sessions\/active(?:\?offset=\d+)?$/.test(path)) {
      return preferences.activeMeetings(
        credentials(targetId),
        Number(new URL(path, "https://meeting.local").searchParams.get("offset") ?? 0),
      )
    }
    throw new AuthFailure("invalid_request", "会议入口无效")
  })
  handle(DESKTOP_CHANNELS.openMeeting, async (raw) => {
    const value = input(raw)
    if (
      (value.path !== undefined && typeof value.path !== "string") ||
      (value.params !== undefined &&
        (!isRecord(value.params) ||
          !Object.values(value.params).every((v) => typeof v === "string")))
    )
      throw new AuthFailure("invalid_request", "会议入口无效")
    return meetings.open(
      credentials(value.targetId),
      value.path as string | undefined,
      value.params as Record<string, string> | undefined,
    )
  })
  handle(DESKTOP_CHANNELS.meetingPreferences, async (raw) => {
    const value = input(raw)
    if (value.change !== undefined && !isRecord(value.change))
      throw new AuthFailure("invalid_request", "会议设置无效")
    return preferences.preferences(
      credentials(value.targetId),
      value.change as MeetingNotificationPreferences | undefined,
    )
  })
  handle(DESKTOP_CHANNELS.openDocuments, async (raw) => {
    const value = input(raw)
    documentWorkspacePath(value as DocumentWorkspaceTarget)
    if (!isRecord(value.bounds)) throw new AuthFailure("invalid_request", "文档区域尺寸无效")
    return documents.open(
      credentials(value.targetId),
      value as unknown as DocumentWorkspaceTarget & {
        bounds: import("../document-workspace").WorkspaceBounds
      },
    )
  })
  handle(DESKTOP_CHANNELS.layoutDocuments, async (raw) => {
    const value = input(raw)
    if (value.bounds !== null && !isRecord(value.bounds))
      throw new AuthFailure("invalid_request", "文档区域尺寸无效")
    return documents.layout(
      value.targetId,
      value.bounds as import("../document-workspace").WorkspaceBounds | null,
    )
  })
  let stop: (() => void) | undefined
  const detach = () => {
    documents.closeAll()
    meetings.closeAll()
    preferences.close()
  }
  const beforeQuit = (event: Electron.Event) => {
    if (!documents.canClose() || !meetings.canQuit()) event.preventDefault()
  }
  app.prependListener("before-quit", beforeQuit)
  return {
    bind(session: import("./reminders").DesktopSession) {
      stop?.()
      detach()
      const update = () => {
        if (!session.current()) return
        void session.client.modules.watch().catch(() => {})
      }
      update()
      stop = session.client.subscribe((event) => {
        if (event.name === "integrations.changed" && !event.data.documentsEnabled)
          documents.closeAll()
      })
      session.signal.addEventListener(
        "abort",
        () => {
          stop?.()
          stop = undefined
          detach()
        },
        { once: true },
      )
    },
    close() {
      stop?.()
      detach()
      app.off("before-quit", beforeQuit)
    },
  }
}
