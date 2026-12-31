import {
  WebContentsView,
  type BeforeSendResponse,
  type OnBeforeSendHeadersListenerDetails,
  type Session,
  type WebContents,
} from "electron"
import { documentIdentity, loadDocumentPage } from "./document-identity"
import { documentProviderHeaders } from "../../../shared/standalone-documents"

type Credentials = {
  assertCurrent(): Promise<void>
  reauthenticate(
    authorize: string,
    transaction: string,
    signal: AbortSignal,
  ): Promise<{ callbackUrl: string }>
  bootstrap(authorize: string, transaction: string, issuer: string): Promise<{ code: string }>
}
type ProviderSession = { userId: string | null }
const world = 1002
const retryDelays = [0, 30_000, 120_000]

/** One recovery coordinator per account-isolated provider browser session. */
export class DocumentSessionRecovery {
  private readonly origin: string
  private readonly pages = new Map<number, { contents: WebContents; detach(): void }>()
  private readonly timer: ReturnType<typeof setInterval>
  private account: string | undefined
  private checking = false
  private stopped = false
  private attempts = 0
  private retryAt = 0
  private healthySince = 0
  private authentication?: {
    contents: WebContents
    identity: ReturnType<typeof documentIdentity>
    cancel(): void
  }

  constructor(
    private readonly providerURL: string,
    private readonly issuer: string,
    private readonly browserSession: Session,
    private readonly credentials: Credentials,
  ) {
    this.origin = new URL(providerURL).origin
    this.timer = setInterval(() => void this.check(), 15_000)
    this.timer.unref()
  }

  watch(contents: WebContents) {
    const check = () => void this.check()
    const detach = () => {
      contents.removeListener("did-finish-load", check)
      contents.removeListener("did-stop-loading", check)
      contents.removeListener("focus", check)
      contents.removeListener("destroyed", detach)
      this.pages.delete(contents.id)
    }
    this.pages.set(contents.id, { contents, detach })
    contents.on("did-finish-load", check)
    // did-finish-load can fire while isLoadingMainFrame() is still true. Record
    // the initial provider account as soon as the full navigation settles.
    contents.on("did-stop-loading", check)
    contents.on("focus", check)
    contents.once("destroyed", detach)
  }

  private isWorkspace(raw: string) {
    try {
      const url = new URL(raw)
      return (
        url.origin === this.origin &&
        (url.pathname === "/studio/" || /^\/studio\/docs\/[^/]+\/?$/.test(url.pathname))
      )
    } catch {
      return false
    }
  }

  private async readSession(contents: WebContents): Promise<ProviderSession | null> {
    // An isolated world avoids changing or wrapping the editor's fetch. No
    // provider credential or native login code is returned to the main page.
    const frame = contents.mainFrame
    const result = (await contents.executeJavaScriptInIsolatedWorld(world, [
      {
        code: `
      (async () => {
        if (location.origin !== ${JSON.stringify(this.origin)}) return null;
        const response = await fetch('/studio/auth/session', {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.timeout(10000)
        });
        if (response.status === 401) return { userId: null };
        if (!response.ok) throw new Error('Document session unavailable');
        const session = await response.json();
        if (session.enabled !== true) return null;
        if (session.user === null) return { userId: null };
        if (typeof session.user?.id !== 'string' || !session.user.id) return null;
        return { userId: session.user.id };
      })()
    `,
      },
    ])) as ProviderSession | null
    if (contents.isDestroyed() || contents.mainFrame !== frame || !this.isWorkspace(frame.url))
      return null
    return result
  }

  private async check() {
    if (this.stopped || this.checking) return
    const page = [...this.pages.values()].find(
      ({ contents }) =>
        !contents.isDestroyed() &&
        !contents.isLoadingMainFrame() &&
        this.isWorkspace(contents.getURL()),
    )
    if (!page) return
    this.checking = true
    try {
      const session = await this.readSession(page.contents)
      if (!session || this.stopped) return
      if (session.userId) {
        // A provider account change must never trigger automatic account repair.
        if (this.account && session.userId !== this.account) {
          this.stop()
          return
        }
        this.account = session.userId
        this.healthySince ||= Date.now()
        // A flapping or immediately revoked session cannot reset the retry cap.
        if (Date.now() - this.healthySince >= 300_000) this.attempts = 0
        return
      }
      this.healthySince = 0
      // Initial login belongs to the normal navigation adapter. Recover only a
      // session whose original provider account was observed in this partition.
      if (!this.account || this.attempts >= retryDelays.length || Date.now() < this.retryAt) return
      const attempt = this.attempts++
      this.retryAt = Date.now() + (retryDelays[attempt + 1] ?? 120_000)
      await this.credentials.assertCurrent()
      if (!this.stopped) await this.authenticate(this.account)
    } catch {
      // Leave the provider's error and manual login available. Network failures
      // are not logout, and recovery must never hide or reload a working editor.
    } finally {
      this.checking = false
    }
  }

  /** Called by the partition's existing request fence; no second webRequest handler. */
  request(details: OnBeforeSendHeadersListenerDetails): BeforeSendResponse | null {
    const url = new URL(details.url)
    if (
      details.webContentsId !== undefined &&
      this.pages.has(details.webContentsId) &&
      ((url.origin === this.origin &&
        ((url.pathname === "/studio/auth/logout" && details.method === "POST") ||
          url.pathname === "/studio/auth/signed-out")) ||
        (url.origin === this.issuer && url.pathname === "/oidc/logout"))
    )
      this.stop()

    const auth = this.authentication
    if (!auth || details.webContentsId !== auth.contents.id) return null
    const headers = { ...details.requestHeaders }
    if (
      details.resourceType === "mainFrame" &&
      auth.identity.consume(details.url, details.method)
    ) {
      for (const key of Object.keys(headers))
        if (["authorization", "origin", "sec-fetch-site"].includes(key.toLowerCase()))
          delete headers[key]
      return { requestHeaders: headers }
    }
    if (url.username || url.password || details.method !== "GET") return { cancel: true }
    if (
      details.resourceType === "mainFrame" &&
      url.origin === this.issuer &&
      url.pathname === "/oidc/authorize"
    ) {
      for (const key of Object.keys(headers))
        if (key.toLowerCase() === "authorization") delete headers[key]
      return { requestHeaders: headers }
    }
    if (
      url.origin === this.origin &&
      ((details.resourceType === "mainFrame" &&
        ["/studio/auth/login", "/studio/auth/callback", "/studio/"].includes(url.pathname)) ||
        (details.resourceType === "xhr" && url.pathname === "/studio/auth/session"))
    )
      return { requestHeaders: documentProviderHeaders(headers) }
    // The hidden browser runs only the authentication round trip, never editor
    // subresources, chat APIs, popups, or interactive identity-provider pages.
    return { cancel: true }
  }

  private async authenticate(expectedAccount: string) {
    const view = new WebContentsView({
      webPreferences: {
        session: this.browserSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    })
    const contents = view.webContents
    let reject!: (error: Error) => void
    let bootstrapped = false
    const complete = new Promise<void>((resolve, fail) => {
      reject = fail
      contents.on("did-finish-load", () => {
        if (contents.getURL() !== this.providerURL) return
        void (async () => {
          if (!bootstrapped) throw new Error("Document login did not authorize")
          const current = await this.readSession(contents)
          await this.credentials.assertCurrent()
          if (this.stopped) throw new Error("Document login cancelled")
          if (current?.userId !== expectedAccount) {
            this.stop()
            throw new Error("Document account changed")
          }
          // MagicDoc rechecks the original account before resuming its own sync
          // queues. This is a hint, never a command to unlock or replay writes.
          await contents.executeJavaScriptInIsolatedWorld(world, [
            {
              code: `
            const channel = new BroadcastChannel('magicdoc-session');
            channel.postMessage('check'); channel.close();
          `,
            },
          ])
          resolve()
        })().catch(fail)
      })
      contents.on("did-navigate", (_event, _url, status) => {
        if (status >= 400) fail(new Error("Document login failed"))
      })
    })
    const identity = documentIdentity(contents, {
      issuer: this.issuer,
      providerOrigins: [this.origin],
      assertCurrent: this.credentials.assertCurrent,
      reauthenticate: (...args) => {
        bootstrapped = true
        return this.credentials.reauthenticate(...args)
      },
      bootstrap: async (...args) => {
        bootstrapped = true
        return this.credentials.bootstrap(...args)
      },
      onFailure: () => reject(new Error("Document automatic login failed")),
    })
    this.authentication = {
      contents,
      identity,
      cancel: () => reject(new Error("Document login cancelled")),
    }
    const timer = setTimeout(() => reject(new Error("Document login timed out")), 30_000)
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    const navigate = (event: Electron.Event, raw: string) => {
      const url = new URL(raw)
      if (
        url.username ||
        url.password ||
        !(
          (url.origin === this.origin &&
            ["/studio/auth/login", "/studio/auth/callback", "/studio/"].includes(url.pathname)) ||
          (url.origin === this.issuer &&
            ["/oidc/authorize", "/oidc/native-session"].includes(url.pathname))
        )
      ) {
        event.preventDefault()
        reject(new Error("Document login requires interaction"))
      }
    }
    contents.on("will-navigate", navigate)
    contents.on("will-redirect", navigate)
    try {
      void loadDocumentPage(contents, this.origin + "/studio/auth/login?next=%2Fstudio%2F").catch(
        (error) => {
          if (!identity.isAuthorizing) reject(error)
        },
      )
      await complete
      this.healthySince = Date.now()
    } finally {
      clearTimeout(timer)
      this.authentication = undefined
      identity.close()
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
    }
  }

  private stop() {
    this.stopped = true
    clearInterval(this.timer)
    this.authentication?.cancel()
  }

  close() {
    this.stop()
    for (const page of this.pages.values()) page.detach()
  }
}
