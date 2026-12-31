import { randomUUID } from "node:crypto"
import { session, type OnBeforeSendHeadersListenerDetails, type BeforeSendResponse } from "electron"

type Handler = (
  details: OnBeforeSendHeadersListenerDetails,
  done: (response: BeforeSendResponse) => void,
) => void
const sessions = new Map<
  string,
  {
    browser: Electron.Session
    references: number
    handlers: Map<number, Handler>
    initialization?: Promise<void>
  }
>()

// Meeting windows and inline preferences share only their immutable account's
// RP cookies and ring-device storage. A settings view never changes media grants.
export function acquireMeetingBrowser(targetId: string, origin: string) {
  const key = targetId + "\0" + origin
  let entry = sessions.get(key)
  if (!entry) {
    const browser = session.fromPartition(`meeting-${randomUUID()}`)
    entry = { browser, references: 0, handlers: new Map() }
    const current = entry
    browser.setPermissionRequestHandler((_contents, _permission, done) => done(false))
    browser.setPermissionCheckHandler(() => false)
    browser.webRequest.onBeforeSendHeaders((details, done) => {
      const handler =
        details.webContentsId === undefined
          ? undefined
          : current.handlers.get(details.webContentsId)
      if (handler) handler(details, done)
      else done({ requestHeaders: details.requestHeaders })
    })
    sessions.set(key, entry)
  }
  entry.references++
  const current = entry
  let released = false
  return {
    session: current.browser,
    shareInitialization(ready: Promise<void>) {
      current.initialization = ready
      const finish = () => {
        if (current.initialization === ready) current.initialization = undefined
      }
      void ready.then(finish, finish)
    },
    async waitForInitialization() {
      // Only share an existing bootstrap. A failed warmup must allow the
      // visible window to run its own normal authorization flow.
      await current.initialization?.catch(() => {})
    },
    onHeaders(id: number, handler: Handler) {
      current.handlers.set(id, handler)
      return () => {
        if (current.handlers.get(id) === handler) current.handlers.delete(id)
      }
    },
    release() {
      if (released) return
      released = true
      if (--current.references > 0) return
      sessions.delete(key)
      current.handlers.clear()
      current.browser.webRequest.onBeforeSendHeaders(null)
      void current.browser.clearStorageData()
    },
  }
}
