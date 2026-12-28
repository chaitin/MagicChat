import { WebContentsView } from "electron"
import { randomUUID } from "node:crypto"
import { documentIdentity as browserIdentity } from "./document-identity"
import { acquireMeetingBrowser } from "./meeting-browser-session"
import type { MeetingLaunch } from "../../../shared/meeting-page"
import type { MeetingNotificationPreferences } from "../shared/desktop"

type Credentials = {
  targetId: string
  assertCurrent(): Promise<void>
  launch(): Promise<MeetingLaunch>
  bootstrap(authorize: string, transaction: string, issuer: string): Promise<{ code: string }>
}
// A renderer-free RP browser provides a fixed preferences transport. Only the
// three public preference values cross IPC; cookies and OIDC/CSRF tokens stay here.
export class MeetingSettingsView {
  private generation = 0
  private configurationRevision = 0
  private appliedConfigurationRevision = 0
  private entry?: {
    targetId: string
    origin: string
    issuer: string
    view: WebContentsView
    ready: Promise<void>
    close(): void
  }

  private async open(credentials: Credentials) {
    const generation = this.generation
    const revision = ++this.configurationRevision
    const launch = await credentials.launch()
    await credentials.assertCurrent()
    if (generation !== this.generation) throw new Error("会议设置已关闭")
    if (!launch.enabled || !launch.url) {
      if (revision >= this.appliedConfigurationRevision) {
        this.appliedConfigurationRevision = revision
        this.discardEntry()
      }
      throw new Error("会议服务尚未配置")
    }
    let target: URL, issuer: URL
    try {
      target = new URL(launch.url)
      issuer = new URL(launch.identity_origin)
      if (
        !["http:", "https:"].includes(target.protocol) ||
        issuer.protocol !== "https:" ||
        [target, issuer].some(
          (url) => url.username || url.password || url.pathname !== "/" || url.search || url.hash,
        )
      )
        throw new Error("会议服务地址无效")
    } catch {
      if (revision >= this.appliedConfigurationRevision) {
        this.appliedConfigurationRevision = revision
        this.discardEntry()
      }
      throw new Error("会议服务地址无效")
    }
    // Both endpoints and the enabled state must still match before any settings
    // request. A cached account alone does not identify the current service.
    const cached = this.entry
    const reusable =
      cached?.targetId === credentials.targetId &&
      cached.origin === target.origin &&
      cached.issuer === issuer.origin &&
      !cached.view.webContents.isDestroyed()
    // Out-of-order reads may share the same initialization, but cannot replace
    // a newer configuration. Explicit close cancels all reads via generation.
    if (revision < this.appliedConfigurationRevision && !reusable)
      throw new Error("会议配置已变化，请重试")
    this.appliedConfigurationRevision = Math.max(revision, this.appliedConfigurationRevision)
    if (reusable) {
      await cached.ready
      await credentials.assertCurrent()
      if (this.entry !== cached || cached.view.webContents.isDestroyed())
        throw new Error("会议设置已关闭")
      return cached
    }
    // Replacing a view does not cancel concurrent readers: once installed,
    // matching readers above share its pending login through cached.ready.
    this.discardEntry()
    const browser = acquireMeetingBrowser(credentials.targetId, target.origin)
    const view = new WebContentsView({
      webPreferences: {
        session: browser.session,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    })
    const contents = view.webContents
    let reject!: (reason: Error) => void,
      resolve!: () => void,
      bootstrapped = false
    const ready = new Promise<void>((done, fail) => {
      resolve = done
      reject = fail
    })
    const identity = browserIdentity(contents, {
      issuer: issuer.origin,
      providerOrigins: [target.origin],
      assertCurrent: credentials.assertCurrent,
      bootstrap: (...args) => {
        bootstrapped = true
        return credentials.bootstrap(...args)
      },
      onFailure: () => reject(new Error("会议设置自动登录失败，请重试")),
    })
    const stopHeaders = browser.onHeaders(contents.id, (details, done) => {
      if (details.resourceType === "mainFrame" && identity.consume(details.url, details.method)) {
        for (const key of Object.keys(details.requestHeaders))
          if (["authorization", "origin", "sec-fetch-site"].includes(key.toLowerCase()))
            delete details.requestHeaders[key]
      }
      done({ requestHeaders: details.requestHeaders })
    })
    const navigate = (event: Electron.Event, raw: string) => {
      try {
        const url = new URL(raw)
        if (
          !url.username &&
          !url.password &&
          (url.origin === target.origin ||
            (url.origin === issuer.origin && url.pathname === "/oidc/authorize"))
        )
          return
      } catch {
        /* Deny invalid destinations. */
      }
      event.preventDefault()
    }
    contents.on("will-navigate", navigate)
    contents.on("will-redirect", navigate)
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("did-finish-load", () => {
      const url = new URL(contents.getURL())
      if (
        url.origin === target.origin &&
        url.pathname === "/" &&
        url.searchParams.get("inline") === "1"
      )
        resolve()
      else if (url.origin === target.origin && url.pathname === "/auth/launch")
        reject(new Error("会议服务版本不支持内嵌设置，请更新会议服务后重试"))
    })
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) reject(new Error("无法连接会议设置，请检查会议服务后重试"))
    })
    contents.on("destroyed", () => reject(new Error("会议设置连接已关闭，请重试")))
    let closed = false
    const entry = {
      targetId: credentials.targetId,
      origin: target.origin,
      issuer: issuer.origin,
      view,
      ready,
      close: () => {
        if (closed) return
        closed = true
        reject(new Error("会议设置已关闭"))
        identity.close()
        stopHeaders()
        if (!contents.isDestroyed()) contents.close()
        browser.release()
      },
    }
    this.entry = entry
    browser.shareInitialization?.(ready)
    const timer = setTimeout(() => reject(new Error("会议设置连接超时，请重试")), 30000)
    const destination = "/?compact=1&settings=1&inline=1"
    void contents
      .loadURL(target.origin + "/auth/launch?" + new URLSearchParams({ return_to: destination }))
      .catch((error) => {
        if (!bootstrapped) reject(error)
      })
    try {
      await ready
      await credentials.assertCurrent()
      if (this.entry !== entry || contents.isDestroyed()) throw new Error("账号已切换")
      return entry
    } catch (error) {
      if (this.entry === entry) this.discardEntry()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async preferences(
    credentials: Credentials,
    change?: Partial<MeetingNotificationPreferences>,
  ): Promise<MeetingNotificationPreferences> {
    if (change)
      for (const [key, value] of Object.entries(change)) {
        if (
          !(key === "receive_calls"
            ? ["members", "friends", "nobody"].includes(String(value))
            : ["do_not_disturb", "device_ring_enabled"].includes(key) && typeof value === "boolean")
        )
          throw new Error("会议设置无效")
      }
    const entry = await this.open(credentials)
    await credentials.assertCurrent()
    if (!entry || this.entry !== entry) throw new Error("账号已切换")
    try {
      const value = (await entry.view.webContents.executeJavaScriptInIsolatedWorld(1003, [
        {
          code: `(async () => {
      if (location.origin !== ${JSON.stringify(entry.origin)}) throw new Error('会议服务地址已变化');
      // HTTP pages may not run their device initialization (crypto.randomUUID
      // needs a secure context). Keep public device IDs in the shared storage.
      const deviceID = sessionStorage.getItem('magicmeet:tab-device') || ${JSON.stringify(randomUUID())};
      const ringDeviceID = localStorage.getItem('magicmeet:ring-device') || ${JSON.stringify(randomUUID())};
      sessionStorage.setItem('magicmeet:tab-device', deviceID);
      localStorage.setItem('magicmeet:ring-device', ringDeviceID);
      const meResponse = await fetch('/api/v1/me', {credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
      if (!meResponse.ok) throw new Error('会议设置暂不可用');
      const me = await meResponse.json();
      if (!me.user) throw new Error('会议登录已失效，请重新打开设置');
      const response = await fetch('/api/v1/preferences', {method:${JSON.stringify(change ? "PATCH" : "GET")},credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','X-CSRF-Token':me.csrf_token,'X-RTC-Device-ID':deviceID, 'X-RTC-Ring-Device-ID':ringDeviceID},body:${change ? "JSON.stringify(" + JSON.stringify(change) + ")" : "undefined"}});
      if (!response.ok) throw new Error('会议设置保存或读取失败');
      const value = await response.json();
      return {receive_calls:value.receive_calls,do_not_disturb:value.do_not_disturb,device_ring_enabled:value.device_ring_enabled};
    })()`,
        },
      ])) as MeetingNotificationPreferences
      await credentials.assertCurrent()
      if (this.entry !== entry) throw new Error("账号已切换")
      return value
    } catch (error) {
      if (this.entry === entry) this.discardEntry()
      throw error
    }
  }
  async activeMeetings(credentials: Credentials, offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000)
      throw new Error("会议分页无效")
    const entry = await this.open(credentials)
    try {
      await credentials.assertCurrent()
      if (this.entry !== entry) throw new Error("账号已切换")
      let timer: ReturnType<typeof setTimeout> | undefined
      let value: unknown
      try {
        value = await Promise.race([
          entry.view.webContents.executeJavaScriptInIsolatedWorld(1003, [
            {
              code: `(async () => {
        if (location.origin !== ${JSON.stringify(entry.origin)}) throw new Error('会议服务地址已变化');
        const device = sessionStorage.getItem('magicmeet:tab-device') || ${JSON.stringify(randomUUID())};
        sessionStorage.setItem('magicmeet:tab-device', device);
        const response = await fetch('/api/v1/meetings/active?offset=${offset}', {
          credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000),
          headers:{'X-RTC-Device-ID':device,'X-RTC-Protocol':'participant-v2'}
        });
        if (!response.ok) throw new Error('无法读取进行中的会议');
        return response.json();
      })()`,
            },
          ]),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("读取进行中的会议超时，请重试")), 15000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      await credentials.assertCurrent()
      if (this.entry !== entry) throw new Error("账号已切换")
      return value
    } catch (error) {
      if (this.entry === entry) this.discardEntry()
      throw error
    }
  }
  private discardEntry() {
    const entry = this.entry
    this.entry = undefined
    entry?.close()
  }
  close() {
    this.generation++
    this.discardEntry()
  }
}
