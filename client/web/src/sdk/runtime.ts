import type { WebClient, WebIdentity } from "@sdk/web"

export type Session = { client: WebClient; identity: WebIdentity }
const base = import.meta.env.SDK_BASE

async function loadWeb() {
  if (!window.isSecureContext || !window.Worker)
    throw Error("web_storage_unavailable")
  return import(/* @vite-ignore */ base + "hosts/web.js") as Promise<
    typeof import("@sdk/web")
  >
}
let runtime: ReturnType<typeof import("@sdk/web").createWebRuntime> | undefined
async function webRuntime() {
  const web = await loadWeb()
  return (runtime ??= web.createWebRuntime(
    { serverId: "web", serverUrl: location.origin },
    new URL(base + "hosts/web-worker.js", location.origin)
  ))
}
export async function webAuth() {
  return (await webRuntime()).auth
}

// StrictMode 重挂载及路由切换必须等待上一实例真正释放 Web Lock。
let closing: Promise<void> = Promise.resolve()
export function openSession(
  onCloseError: (error: unknown) => void,
  onHistoryFailure: () => void
) {
  const cancel = new AbortController()
  const opened = closing.then(async () => {
    const { signal } = cancel
    signal.throwIfAborted()
    const worker = await webRuntime()
    if (!navigator.locks || !navigator.storage?.getDirectory)
      throw Error("web_storage_unavailable")
    const identity = await worker.auth.restore(signal)
    signal.throwIfAborted()
    const client = await worker.createClient(identity.userId, {
      online: navigator.onLine,
    })
    try {
      signal.throwIfAborted()
      if (!client.state?.current || !client.state.subscribe)
        throw Error("sdk_upgrade_required")
      // Web 独立 Worker 不经过托管账号管理器。历史隔离故障可能早于首屏，不能作为普通离线继续展示。
      client.subscribe((event) => {
        if (signal.aborted || event.name !== "sync.failed") return
        if (event.data.scope === "history" || event.data.marked === false) {
          close()
          onHistoryFailure()
        }
      })
      await client.start()
      signal.throwIfAborted()
      return { client, identity }
    } catch (e) {
      await client.close().catch(onCloseError)
      throw e
    }
  })
  function close() {
    if (cancel.signal.aborted) return
    cancel.abort()
    // 打开失败已由 opened 的订阅方处理，关闭失败单独提示且不能卡住下一次打开。
    closing = opened.then(
      (s) => s.client.close().catch(onCloseError),
      () => undefined
    )
  }
  return { opened, close }
}
