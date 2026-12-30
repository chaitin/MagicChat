import { pathToFileURL } from "node:url"
import {
  createIntegrations,
  type IntegrationClient,
} from "../../../../integrations/typescript/integrations"
import { desktopIntegrationHost } from "../../../../integrations/hosts/integration-desktop"
import { integrationNetwork } from "../../../../integrations/hosts/integration-network"
import { applicationRequest, applicationResult } from "../../../../integrations/hosts/application"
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
  integrationRoot: string,
) {
  const theme = () => accounts.getAppSettings().then((settings) => settings.theme)
  const documents = new DocumentWorkspace(
    main,
    join(__dirname, "../preload/documentWorkspace.cjs"),
    theme,
  )
  const meetings = new MeetingWindow(theme)
  const preferences = new MeetingSettingsView()
  const clients = new WeakMap<AbortSignal, Promise<IntegrationClient>>()
  function integration(targetId: string) {
    const scope = accounts.workspace(targetId)
    let pending = clients.get(scope.signal)
    if (!pending) {
      pending = createIntegrations({
        serverId: scope.serverId,
        serverUrl: scope.serverUrl,
        userId: scope.userId,
        host: desktopIntegrationHost(
          async (op, signal, context) => {
            // Core can revoke its own external meeting session after the IM
            // account has detached. This capability never reaches chat routes.
            if (context?.cleanup && op.action === "external") return integrationNetwork(op, signal)
            scope.check()
            if (op.action !== "chat") return integrationNetwork(op, signal)
            const request = applicationRequest(op)
            const raw = await accounts.requestApplicationJSON(
              scope.client,
              request,
              AbortSignal.any([signal, scope.signal]),
            )
            scope.check()
            return applicationResult(raw, op.raw)
          },
          pathToFileURL(integrationRoot + "/"),
        ),
      })
      clients.set(scope.signal, pending)
      scope.signal.addEventListener(
        "abort",
        () => {
          void pending!.then((client) => client.close()).catch(() => {})
        },
        { once: true },
      )
    }
    return pending
  }
  function credentials(targetId: string) {
    const scope = accounts.workspace(targetId)
    const client = integration(targetId)
    const assertCurrent = async () => scope.check()
    return {
      targetId,
      userId: scope.userId,
      serverUrl: scope.serverUrl,
      assertCurrent,
      workspace: () => client.then((sdk) => sdk.documents.workspace()),
      reauthenticate: (authorizeUrl: string, transaction: string, signal: AbortSignal) =>
        client.then((sdk) =>
          sdk.documents.reauthenticate({ authorizeUrl, transaction }, { signal }),
        ),
      bootstrap: (authorizeUrl: string, transaction: string, issuer: string) =>
        client.then((sdk) => sdk.identity.bootstrap({ authorizeUrl, transaction, issuer })),
      launch: () => client.then((sdk) => sdk.meetings.launch()),
      openMeeting: (path?: string, params?: Record<string, string>) =>
        client.then((sdk) => sdk.meetings.open({ path, params })),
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
      const configuration = await (await integration(targetId)).meetings.launch()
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
  let binding = 0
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
    beforeLeave(targetId: string) {
      accounts.workspace(targetId).check()
      if (
        !documents.canClose("请确认文档已保存或同步，确定切换或退出账号吗？") ||
        !meetings.canQuit()
      )
        throw new AuthFailure("cancelled", "已取消账号交接")
    },
    bind(session: import("./reminders").DesktopSession) {
      const generation = ++binding
      stop?.()
      detach()
      const pending = integration(session.targetId)
      void pending
        .then(async (client) => {
          if (generation !== binding || !session.current()) return
          const stopModules = client.subscribe((event) => {
            if (event.name === "integrations.changed" && !event.data.documentsEnabled)
              documents.closeAll()
          })
          const stopRealtime = session.client.subscribe((event) => {
            if (
              (event.name === "application.event" && event.data.event.startsWith("rtc.")) ||
              (event.name === "connection.changed" && event.data === "ready")
            )
              void client.meetings.invalidate().catch(() => {})
          })
          stop = () => {
            stopModules()
            stopRealtime()
            void client.close().catch(() => {})
          }
          await client.modules.watch()
        })
        .catch(() => {})
      session.signal.addEventListener(
        "abort",
        () => {
          if (generation !== binding) return
          stop?.()
          stop = undefined
          detach()
        },
        { once: true },
      )
    },
    close() {
      binding++
      stop?.()
      detach()
      app.off("before-quit", beforeQuit)
    },
  }
}
