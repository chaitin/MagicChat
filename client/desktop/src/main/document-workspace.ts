import { documentIdentity, loadDocumentPage } from "./document-identity"
import { DocumentSessionRecovery } from "./document-session-recovery"
import { DESKTOP_CHANNELS } from "../shared/desktop"
import {
  parseStandaloneDocuments,
  isStandaloneDocumentNavigation,
  documentProviderHeaders,
  documentLoginURL,
  isStandaloneDocumentEditor,
  isDocumentIdentityLoginAction,
  standaloneDocumentURL,
  DocumentIdentityNavigation,
  isDocumentIdentityNavigation,
  type StandaloneDocuments,
} from "../../../shared/standalone-documents"
import { randomUUID } from "node:crypto"
import {
  WebContentsView,
  dialog,
  nativeTheme,
  session,
  BrowserWindow,
  type WebContents,
  type OnBeforeSendHeadersListenerDetails,
  type BeforeSendResponse,
} from "electron"
import { documentWorkspaceThemeScript, type DocumentTheme } from "../../../shared/document-theme"
import { documentOfficeThemeScript } from "../../../shared/document-office-theme"
import {
  documentWorkspaceEntry,
  documentWorkspacePath,
  isDocumentWorkspaceNavigation,
  type DocumentWorkspaceTarget,
} from "../../../shared/document-workspace"

type Credentials = {
  targetId: string
  serverUrl: string
  userId: string
  assertCurrent: () => Promise<void>
  reauthenticate: (
    authorize: string,
    transaction: string,
    signal: AbortSignal,
  ) => Promise<{ callbackUrl: string }>
  bootstrap: (
    authorizeUrl: string,
    transaction: string,
    issuer: string,
  ) => Promise<{ code: string }>
  workspace: () => Promise<unknown>
}
export type WorkspaceBounds = { x: number; y: number; width: number; height: number }

type HeaderHandler = (
  details: OnBeforeSendHeadersListenerDetails,
  done: (result: BeforeSendResponse) => void,
) => void

// Electron allows just one header listener per partition. Dispatch by view ID
// so opening a card cannot replace another editor's request policy.
function createDocumentBrowser(config: StandaloneDocuments, credentials: Credentials) {
  const isolated = session.fromPartition("documents-" + randomUUID())
  const recovery = new DocumentSessionRecovery(
    config.url,
    config.identity_origin,
    isolated,
    credentials,
  )
  const handlers = new Map<number, HeaderHandler>()
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.webRequest.onBeforeSendHeaders((details, done) => {
    const response = recovery.request(details)
    if (response) return done(response)
    const handler =
      details.webContentsId === undefined ? undefined : handlers.get(details.webContentsId)
    if (handler) handler(details, done)
    else done({ cancel: true })
  })
  let ready: Promise<void> | undefined
  return {
    isolated,
    recovery,
    handlers,
    invalidate() {
      // Editors may retain this partition after the failed list is removed.
      // Its replacement must enter login again rather than load a guest list.
      ready = undefined
    },
    async open(destination: string, load: (url: string) => Promise<void>) {
      // The provider owns a single pending browser transaction. Concurrent
      // windows must wait for that transaction, not start competing logins.
      if (ready) {
        await ready
        return load(destination)
      }
      const opening = load(documentLoginURL(config, destination))
      ready = opening
      try {
        await opening
      } catch (error) {
        if (ready === opening) ready = undefined
        throw error
      }
    },
    dispose() {
      recovery.close()
      isolated.webRequest.onBeforeSendHeaders(null)
      void isolated.clearStorageData().catch(() => undefined)
    },
  }
}

export class DocumentWorkspace {
  private resources = new Map<
    string,
    {
      window: BrowserWindow
      workspace: Pick<DocumentWorkspace, "syncTheme" | "canClose" | "closeAll">
    }
  >()
  private generation = 0
  private warming = false
  private themeRevision = 0
  private entry: {
    targetId: string
    serverUrl: string
    standalone: StandaloneDocuments
    view: WebContentsView
    opening: Promise<void>
    openPage: (url: string) => Promise<void>
    openLogin: (url: string) => Promise<void>
    identityFailed: boolean
    attached: boolean
    dirty: boolean
    clear: () => void
  } | null = null
  constructor(
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly preloadPath: string,
    private readonly getTheme: () => Promise<DocumentTheme> = async () => "system",
    private readonly resourceWindow = false,
    private readonly browsers = new Map<string, ReturnType<typeof createDocumentBrowser>>(),
  ) {}
  async warm(credentials: Credentials) {
    if (this.entry || this.warming || this.resourceWindow) return
    this.warming = true
    try {
      await this.open(credentials, { bounds: { x: 0, y: 0, width: 0, height: 0 } }, true)
    } finally {
      this.warming = false
    }
  }
  async open(
    credentials: Credentials,
    input: DocumentWorkspaceTarget & { bounds: WorkspaceBounds },
    warm = false,
  ) {
    if (!this.resourceWindow && (input.resourceId || input.documentId))
      return this.openResource(credentials, input)
    documentWorkspaceEntry(credentials.serverUrl, input)
    const generation = this.generation
    const standalone = parseStandaloneDocuments(await credentials.workspace())
    await credentials.assertCurrent()
    if (generation !== this.generation) throw new Error("账号已切换，请重新打开文档")
    if (warm && (this.entry || !standalone.integrations?.length)) return null
    const providerURL = standaloneDocumentURL(standalone, input)
    const url = providerURL
    const resourcePath = documentWorkspacePath(input)
    const window = this.getMainWindow()
    if (!window || window.isDestroyed()) throw new Error("主窗口不可用")
    if (this.entry && this.entry.targetId !== credentials.targetId) this.closeAll()
    if (
      this.entry &&
      (this.entry.standalone.url !== standalone.url ||
        this.entry.standalone.identity_origin !== standalone.identity_origin ||
        JSON.stringify([...this.entry.standalone.origins].sort()) !==
          JSON.stringify([...standalone.origins].sort()) ||
        JSON.stringify([...(this.entry.standalone.integrations ?? [])].sort()) !==
          JSON.stringify([...(standalone.integrations ?? [])].sort()) ||
        JSON.stringify(this.entry.standalone.login_providers ?? []) !==
          JSON.stringify(standalone.login_providers ?? []))
    ) {
      if (!this.canClose("文档服务地址已更新，确定重新连接吗？")) {
        this.layout(credentials.targetId, input.bounds)
        return null
      }
      this.closeAll()
    }
    if (this.entry) {
      const entry = this.entry
      if (entry.identityFailed) {
        entry.identityFailed = false
        entry.opening = entry.openLogin(providerURL)
      }
      this.layout(credentials.targetId, input.bounds)
      try {
        await entry.opening
        const current = new URL(entry.view.webContents.getURL())
        const destination = new URL(providerURL)
        const atProvider =
          current.origin === destination.origin &&
          current.pathname.replace(/\/$/, "") === destination.pathname.replace(/\/$/, "")
        const atBootstrap =
          isDocumentWorkspaceNavigation(current.href, credentials.serverUrl) &&
          current.pathname === resourcePath
        if (input.integrationId && !atProvider && !atBootstrap) {
          if (!this.canClose("请确认当前文档已保存，确定打开另一篇文档吗？")) return null
          entry.opening = entry.openPage(providerURL)
          await entry.opening
        }
      } catch (error) {
        // Cancelling the editor's beforeunload protection must keep its view.
        if ((error as { code?: string })?.code === "ERR_ABORTED") return null
        // Remove the failed native view so the renderer's error and reconnect
        // button are visible. A retry will bootstrap a fresh account view.
        if (this.entry === entry) this.clearEntry()
        throw error
      }
      return null
    }
    const browserKey = JSON.stringify([
      credentials.targetId,
      credentials.serverUrl,
      credentials.userId,
      standalone,
    ])
    let browser = this.browsers.get(browserKey)
    if (!browser) {
      browser = createDocumentBrowser(standalone, credentials)
      this.browsers.set(browserKey, browser)
    }
    const { isolated, recovery, handlers } = browser
    const releaseHandler = (id: number) => {
      handlers.delete(id)
      // A failed list reconnect leaves provider editors alive in this partition.
      // Dispose only after the last list, card or popup releases its policy.
      if (!handlers.size && this.browsers.get(browserKey) === browser) {
        browser.dispose()
        this.browsers.delete(browserKey)
      }
    }
    const identityNavigation = new DocumentIdentityNavigation(standalone)
    const serverOrigin = new URL(credentials.serverUrl).origin
    let workspaceOrigin = serverOrigin
    const view = new WebContentsView({
      webPreferences: {
        session: isolated,
        preload: this.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    const viewId = view.webContents.id
    const popups = new Map<
      number,
      { contents: WebContents; identity: DocumentIdentityNavigation }
    >()
    const nativeIdentity = documentIdentity(view.webContents, {
      issuer: standalone.identity_origin,
      providerOrigins: standalone.origins,
      reauthenticate: credentials.reauthenticate,
      bootstrap: credentials.bootstrap,
      assertCurrent: credentials.assertCurrent,
      onFailure: () => {
        browser.invalidate()
        if (this.entry !== entry || window.isDestroyed()) return
        const message = "文档自动登录失败，请重新连接"
        if (this.resourceWindow) {
          void dialog.showMessageBox(window, { type: "error", message }).catch(() => undefined)
          return
        }
        // Detached warm views still need to retry login when opened again.
        // Only the user-facing failure notification is suppressed in the background.
        entry.identityFailed = true
        if (warm && !entry.attached) return
        this.layout(entry.targetId, null)
        window.webContents.send(DESKTOP_CHANNELS.documentOpenFailed, {
          targetId: entry.targetId,
          message,
        })
      },
    })
    const headers: HeaderHandler = (details, done) => {
      try {
        const request = new URL(details.url)
        if (
          details.webContentsId === viewId &&
          details.resourceType === "mainFrame" &&
          nativeIdentity.consume(details.url, details.method)
        ) {
          for (const key of Object.keys(details.requestHeaders))
            if (["authorization", "origin", "sec-fetch-site"].includes(key.toLowerCase()))
              delete details.requestHeaders[key]
          done({ requestHeaders: details.requestHeaders })
          return
        }
        if (details.webContentsId !== viewId) {
          const popup =
            details.webContentsId === undefined ? undefined : popups.get(details.webContentsId)
          if (!popup) {
            done({ cancel: true })
            return
          }
          const frame = popup.contents.mainFrame
          const identityRequest =
            details.frame === frame &&
            ((details.resourceType === "mainFrame" &&
              (isDocumentIdentityNavigation(details.url, standalone.identity_origin) ||
                popup.identity.request(details.url, frame.url, details.method))) ||
              isDocumentIdentityLoginAction(
                details.url,
                details.method,
                frame.url,
                standalone.identity_origin,
              ))
          // Provider popups share only this account's isolated browser session.
          // They never inherit the native credential used to bootstrap the list.
          if (
            request.pathname.startsWith("/api/client/") &&
            [serverOrigin, standalone.identity_origin].includes(request.origin) &&
            !identityRequest
          ) {
            done({ cancel: true })
            return
          }
          for (const key of Object.keys(details.requestHeaders))
            if (key.toLowerCase() === "authorization") delete details.requestHeaders[key]
          if (!identityRequest)
            details.requestHeaders = documentProviderHeaders(details.requestHeaders)
          done({ requestHeaders: details.requestHeaders })
          return
        }
        const frame = details.frame
        if (
          frame === view.webContents.mainFrame &&
          details.resourceType === "mainFrame" &&
          isDocumentIdentityNavigation(details.url, standalone.identity_origin)
        ) {
          // The isolated browser's issuer cookie is needed for authorize,
          // resume and logout, even when the editor shares this origin.
          for (const key of Object.keys(details.requestHeaders))
            if (key.toLowerCase() === "authorization") delete details.requestHeaders[key]
          done({ requestHeaders: details.requestHeaders })
          return
        }
        if (
          frame === view.webContents.mainFrame &&
          details.resourceType === "mainFrame" &&
          identityNavigation.request(details.url, frame?.url ?? "", details.method)
        ) {
          for (const key of Object.keys(details.requestHeaders))
            if (key.toLowerCase() === "authorization") delete details.requestHeaders[key]
          if (request.origin !== standalone.identity_origin)
            details.requestHeaders = documentProviderHeaders(details.requestHeaders)
          done({ requestHeaders: details.requestHeaders })
          return
        }
        if (
          frame &&
          frame === view.webContents.mainFrame &&
          details.resourceType === "xhr" &&
          isDocumentIdentityLoginAction(
            details.url,
            details.method,
            frame.url,
            standalone.identity_origin,
          )
        ) {
          // Interactive login must establish its own cookie and must never see
          // the native account credential, even when the issuer uses another origin.
          for (const key of Object.keys(details.requestHeaders))
            if (key.toLowerCase() === "authorization") delete details.requestHeaders[key]
          done({ requestHeaders: details.requestHeaders })
          return
        }
        if (
          (request.origin === serverOrigin ||
            request.origin === workspaceOrigin ||
            request.origin === standalone.identity_origin) &&
          request.pathname.startsWith("/api/client/")
        ) {
          done({ cancel: true })
          return
        } else if (
          standalone.origins.includes(request.origin) ||
          identityNavigation.providerRequest(details.url)
        ) {
          details.requestHeaders = documentProviderHeaders(details.requestHeaders)
        } else if (
          request.origin !== serverOrigin &&
          request.origin !== workspaceOrigin &&
          request.origin !== standalone.identity_origin
        ) {
          for (const key of Object.keys(details.requestHeaders)) {
            if (["authorization", "cookie"].includes(key.toLowerCase()))
              delete details.requestHeaders[key]
          }
        }
        done({ requestHeaders: details.requestHeaders })
      } catch {
        done({ cancel: true })
      }
    }
    handlers.set(viewId, headers)
    const allow = (url: string) =>
      identityNavigation.request(url, view.webContents.getURL()) ||
      isDocumentWorkspaceNavigation(url, credentials.serverUrl) ||
      isStandaloneDocumentNavigation(url, standalone)
    const providerEditor = (url: string) => isStandaloneDocumentEditor(url, standalone.origins)
    const openProviderEditor = (url: string) => {
      if (providerEditor(url) && (!warm || entry.attached))
        void view.webContents
          .executeJavaScript("window.open(" + JSON.stringify(url) + ', "_blank", "noopener")', true)
          .catch(() => undefined)
    }
    view.webContents.on("will-navigate", (event, url) => {
      if (!this.resourceWindow && providerEditor(url)) {
        event.preventDefault()
        openProviderEditor(url)
      } else if (!allow(url) && url !== standalone.identity_origin + "/oidc/native-session")
        event.preventDefault()
    })
    view.webContents.on("did-navigate", (_event, url) => identityNavigation.committed(url))
    view.webContents.on("will-redirect", (event, url) => {
      if (!this.resourceWindow && providerEditor(url)) {
        event.preventDefault()
        openProviderEditor(url)
      } else if (!allow(url) && url !== standalone.identity_origin + "/oidc/native-session")
        event.preventDefault()
      else if (isDocumentWorkspaceNavigation(url, credentials.serverUrl))
        workspaceOrigin = new URL(url).origin
    })
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (warm && !entry.attached) return { action: "deny" }
      // Creation opens about:blank before an async request, then navigates that
      // WindowProxy to the new document. Keep it outside the embedded list.
      const source = new URL(view.webContents.getURL())
      if (
        standalone.origins.includes(source.origin) &&
        (url === "about:blank" || providerEditor(url))
      ) {
        return {
          action: "allow",
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            width: 1200,
            height: 850,
            title: "文档",
            webPreferences: {
              session: isolated,
              preload: this.preloadPath,
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
              webSecurity: true,
            },
          },
        }
      }
      if (allow(url)) void view.webContents.loadURL(url).catch(() => undefined)
      return { action: "deny" }
    })
    view.webContents.on("did-create-window", (popup) => {
      const contents = popup.webContents
      recovery.watch(contents)
      const contentsID = contents.id
      const identity = new DocumentIdentityNavigation(standalone)
      const popupLogin = documentIdentity(contents, {
        issuer: standalone.identity_origin,
        providerOrigins: standalone.origins,
        reauthenticate: credentials.reauthenticate,
        assertCurrent: credentials.assertCurrent,
        bootstrap: credentials.bootstrap,
        onFailure: () => {
          browser.invalidate()
          if (!popup.isDestroyed())
            void dialog
              .showMessageBox(popup, { type: "error", message: "文档登录失败，请重新打开" })
              .catch(() => undefined)
        },
      })
      const key = "popup:" + contentsID
      let dirty = false
      popups.set(contentsID, { contents, identity })
      handlers.set(contentsID, headers)
      const canClose = (message = "请确认文档已保存或同步，确定退出吗？") =>
        contents.isDestroyed() ||
        (!dirty && !providerEditor(contents.getURL())) ||
        dialog.showMessageBoxSync(popup, {
          type: "warning",
          message,
          buttons: ["继续编辑", "退出"],
          defaultId: 0,
          cancelId: 0,
        }) === 1
      let revision = 0
      const syncTheme = async (theme?: DocumentTheme) => {
        const current = ++revision
        const preference = theme ?? (await this.getTheme())
        if (
          contents.isDestroyed() ||
          current !== revision ||
          !standalone.origins.includes(new URL(contents.getURL()).origin)
        )
          return
        await contents.executeJavaScript(
          "window.magicdocAppearance?.set(" + JSON.stringify(preference) + ")",
        )
      }
      contents.on("did-stop-loading", () => {
        void syncTheme().catch(() => undefined)
      })
      const managed = {
        window: popup,
        workspace: {
          canClose,
          syncTheme,
          closeAll: () => {
            if (!popup.isDestroyed()) popup.destroy()
          },
        },
      }
      this.resources.set(key, managed)
      const navigation = (event: Electron.Event, url: string) => {
        if (
          !(
            isStandaloneDocumentNavigation(url, standalone) ||
            identity.request(url, contents.getURL())
          )
        )
          event.preventDefault()
      }
      contents.on("will-navigate", navigation)
      contents.on("will-redirect", navigation)
      contents.on("did-navigate", (_event, url) => identity.committed(url))
      contents.setWindowOpenHandler(() => ({ action: "deny" }))
      contents.on("ipc-message", (event, channel, value) => {
        if (
          event.senderFrame === contents.mainFrame &&
          channel === "document-workspace:dirty" &&
          typeof value === "boolean"
        )
          dirty = value
      })
      contents.on("will-prevent-unload", (event) => {
        if (canClose()) event.preventDefault()
      })
      popup.on("close", (event) => {
        if (!canClose()) event.preventDefault()
      })
      popup.on("closed", () => {
        popupLogin.close()
        this.resources.delete(key)
        popups.delete(contentsID)
        releaseHandler(contentsID)
      })
    })
    view.webContents.on("will-prevent-unload", (event) => {
      const choice = dialog.showMessageBoxSync(window, {
        type: "warning",
        message: "文档仍有尚未保存的更改，确定离开吗？",
        buttons: ["继续编辑", "离开文档"],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice === 1) event.preventDefault()
    })
    const updateTheme = () => {
      void this.syncTheme().catch(() => undefined)
    }
    nativeTheme.on("updated", updateTheme)
    const entry = {
      targetId: credentials.targetId,
      serverUrl: credentials.serverUrl,
      standalone,
      view,
      opening: Promise.resolve(),
      openPage: async (url: string) => {
        const previous = nativeIdentity.pending
        try {
          await loadDocumentPage(view.webContents, url)
        } catch (error) {
          if (
            previous === nativeIdentity.pending ||
            !["ERR_ABORTED", "ERR_FAILED"].includes((error as { code?: string }).code ?? "")
          )
            throw error
        }
        if (previous !== nativeIdentity.pending) await nativeIdentity.pending
      },
      identityFailed: false,
      openLogin: (url: string) => browser.open(url, entry.openPage),
      attached: false,
      dirty: false,
      clear: () => {
        nativeIdentity.close()
        nativeTheme.removeListener("updated", updateTheme)
        releaseHandler(viewId)
      },
    }
    view.webContents.on("ipc-message", (event, channel, ...args) => {
      if (
        event.senderFrame === view.webContents.mainFrame &&
        channel === "document-workspace:dirty" &&
        typeof args[0] === "boolean"
      )
        entry.dirty = args[0]
    })
    this.entry = entry
    recovery.watch(view.webContents)
    // Includes nested editor navigations, while coalescing all frame loads.
    view.webContents.on("did-stop-loading", updateTheme)
    if (!warm) this.layout(credentials.targetId, input.bounds)
    entry.opening = browser.open(url, entry.openPage)
    try {
      await entry.opening
      if (input.resourceId && view.webContents.getURL() === standalone.url)
        await entry.openPage(url)
    } catch (error) {
      if (this.entry === entry) this.clearEntry()
      throw error
    }
    return null
  }
  private async openResource(
    credentials: Credentials,
    input: DocumentWorkspaceTarget & { bounds: WorkspaceBounds },
  ) {
    // Validate and fence the immutable account before exposing or reusing a view.
    const generation = this.generation
    documentWorkspacePath(input)
    await credentials.assertCurrent()
    if (generation !== this.generation) throw new Error("账号已切换，请重新打开文档")
    const key = JSON.stringify([
      credentials.targetId,
      credentials.serverUrl,
      credentials.userId,
      documentWorkspacePath(input),
    ])
    const existing = this.resources.get(key)
    if (existing && !existing.window.isDestroyed()) {
      existing.window.show()
      existing.window.focus()
      return null
    }
    const window = new BrowserWindow({
      width: 1200,
      height: 850,
      title: "文档",
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    const workspace = new DocumentWorkspace(
      () => window,
      this.preloadPath,
      this.getTheme,
      true,
      this.browsers,
    )
    const entry = { window, workspace }
    this.resources.set(key, entry)
    const layout = () => {
      if (window.isDestroyed()) return
      const { width, height } = window.getContentBounds()
      workspace.layout(credentials.targetId, { x: 0, y: 0, width, height })
    }
    window.on("resize", layout)
    window.on("close", (event) => {
      if (!workspace.canClose()) event.preventDefault()
    })
    window.on("closed", () => {
      if (this.resources.get(key) === entry) this.resources.delete(key)
      workspace.closeAll()
    })
    try {
      const { width, height } = window.getContentBounds()
      await workspace.open(credentials, { ...input, bounds: { x: 0, y: 0, width, height } })
      await credentials.assertCurrent()
      if (generation !== this.generation) throw new Error("账号已切换，请重新打开文档")
      if (!window.isDestroyed()) {
        layout()
        window.show()
      }
    } catch (error) {
      if (this.resources.get(key) === entry) this.resources.delete(key)
      workspace.closeAll()
      if (!window.isDestroyed()) window.destroy()
      throw error
    }
    return null
  }
  async syncTheme(theme?: DocumentTheme) {
    await Promise.all([...this.resources.values()].map((entry) => entry.workspace.syncTheme(theme)))
    const entry = this.entry
    if (!entry || entry.view.webContents.isDestroyed()) return
    const revision = ++this.themeRevision
    const preference = theme ?? (await this.getTheme())
    if (
      revision !== this.themeRevision ||
      this.entry !== entry ||
      entry.view.webContents.isDestroyed()
    )
      return
    const url = entry.view.webContents.getURL()
    // Only our authenticated application receives the native preference.
    if (
      !isDocumentWorkspaceNavigation(url, entry.serverUrl) &&
      !entry.standalone.origins.includes(new URL(url).origin)
    )
      return
    const dark =
      preference === "dark" || (preference === "system" && nativeTheme.shouldUseDarkColors)
    entry.view.setBackgroundColor(dark ? "#191919" : "#ffffff")
    await entry.view.webContents.executeJavaScript(
      entry.standalone.origins.includes(new URL(url).origin)
        ? "window.magicdocAppearance?.set(" + JSON.stringify(preference) + ")"
        : documentWorkspaceThemeScript(preference, entry.serverUrl),
    )
    if (
      revision !== this.themeRevision ||
      this.entry !== entry ||
      entry.view.webContents.isDestroyed()
    )
      return
    // A native WebContentsView can call the existing theme API in its nested
    // Office frames while keeping the independent service and web security intact.
    for (const frame of entry.view.webContents.mainFrame.framesInSubtree) {
      try {
        const target = new URL(frame.url)
        if (
          !/\/web-apps\/apps\/(?:document|spreadsheet|presentation|pdf|visio)editor\/main\//.test(
            target.pathname,
          )
        )
          continue
        let studio = frame.parent
        while (studio && new URL(studio.url).pathname !== "/studio/") studio = studio.parent
        if (
          !studio ||
          new URL(studio.url).origin !== target.origin ||
          studio.parent !== entry.view.webContents.mainFrame
        )
          continue
        await frame.executeJavaScript(documentOfficeThemeScript(dark ? "dark" : "light"))
      } catch {
        // Frame navigation or an unsupported provider must not interrupt editing.
      }
    }
  }
  layout(targetId: string, bounds: WorkspaceBounds | null) {
    const window = this.getMainWindow(),
      entry = this.entry
    if (!window || window.isDestroyed() || !entry || entry.targetId !== targetId) return null
    if (bounds === null || entry.identityFailed) {
      if (entry.attached) window.contentView.removeChildView(entry.view)
      entry.attached = false
      return null
    }
    if (
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(
        (value) => Number.isFinite(value) && value >= 0,
      )
    )
      throw new Error("文档区域尺寸无效")
    const area = window.getContentBounds()
    const zoom = window.webContents.getZoomFactor()
    const x = Math.min(Math.round(bounds.x * zoom), area.width),
      y = Math.min(Math.round(bounds.y * zoom), area.height)
    entry.view.setBounds({
      x,
      y,
      width: Math.max(0, Math.min(Math.round(bounds.width * zoom), area.width - x)),
      height: Math.max(0, Math.min(Math.round(bounds.height * zoom), area.height - y)),
    })
    if (!entry.attached) window.contentView.addChildView(entry.view)
    entry.attached = true
    return null
  }
  canClose(message = "请确认文档已保存或同步，确定退出吗？") {
    if ([...this.resources.values()].some((entry) => !entry.workspace.canClose(message)))
      return false
    const window = this.getMainWindow()
    const entry = this.entry
    if (!entry || !window || window.isDestroyed() || entry.view.webContents.isDestroyed())
      return true
    if (
      !entry.dirty &&
      !isStandaloneDocumentEditor(entry.view.webContents.getURL(), entry.standalone.origins)
    )
      return true
    return (
      dialog.showMessageBoxSync(window, {
        type: "warning",
        message,
        buttons: ["继续编辑", "退出"],
        defaultId: 0,
        cancelId: 0,
      }) === 1
    )
  }
  closeAll() {
    this.generation++
    const resources = [...this.resources.values()]
    this.resources.clear()
    for (const resource of resources) {
      resource.workspace.closeAll()
      if (!resource.window.isDestroyed()) resource.window.destroy()
    }
    this.clearEntry()
  }
  private clearEntry() {
    const entry = this.entry
    this.entry = null
    if (!entry) return
    const window = this.getMainWindow()
    if (entry.attached && window && !window.isDestroyed())
      window.contentView.removeChildView(entry.view)
    if (!entry.view.webContents.isDestroyed())
      entry.view.webContents.close({ waitForBeforeUnload: false })
    entry.clear()
  }
}
