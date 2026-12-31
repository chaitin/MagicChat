import type { BrowserWindow, Session } from "electron"
import type { RTCJoinResult } from "../../../../integrations/typescript/meeting-media"

/** Present an account-issued native media grant without browser credentials. */
export function privateCallMedia(main: () => BrowserWindow | null) {
  const sessions = new WeakMap<Session, Map<symbol, { owner: number; base: URL; token: string }>>()
  return (result: RTCJoinResult) => {
    const window = main()
    if (!window || window.isDestroyed()) throw Error("closed")
    const base = new URL(result.livekit_url)
    if (
      !["wss:", "ws:"].includes(base.protocol) ||
      (base.protocol === "ws:" && !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !result.token
    )
      throw Error("invalid_media")
    const session = window.webContents.session
    let grants = sessions.get(session)
    if (!grants) {
      grants = new Map()
      sessions.set(session, grants)
      const current = grants
      session.webRequest.onBeforeSendHeaders(
        { urls: ["ws://*/*", "wss://*/*"] },
        (details, callback) => {
          const headers = { ...details.requestHeaders }
          const owner = main()
          if (owner && !owner.isDestroyed() && details.webContentsId === owner.webContents.id) {
            const url = new URL(details.url)
            for (const grant of current.values()) {
              const path = grant.base.pathname.replace(/\/$/, "") + "/rtc"
              if (
                details.webContentsId === grant.owner &&
                url.origin === grant.base.origin &&
                [path, path + "/v1"].includes(url.pathname) &&
                url.searchParams.get("access_token") === grant.token
              ) {
                // Native admission remains token-bound. Other windows, URLs and
                // credentials keep their ordinary browser Origin and Cookie.
                for (const key of Object.keys(headers))
                  if (["origin", "cookie"].includes(key.toLowerCase())) delete headers[key]
                break
              }
            }
          }
          callback({ requestHeaders: headers })
        },
      )
    }
    const id = Symbol()
    grants.set(id, { owner: window.webContents.id, base, token: result.token })
    return () => grants.delete(id)
  }
}
