import type { Client } from "@sdk"
import type { WebIdentity } from "@sdk/web"

export type Session = { client: Client; identity: WebIdentity }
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
export function sdkError(error: unknown) {
  const code = error instanceof Error ? error.message : ""
  switch (code) {
    case "account_busy":
      return "当前浏览器已有聊天窗口，请关闭后重试"
    case "web_storage_unavailable":
      return "无法打开本地消息库，请使用支持 OPFS 的浏览器并通过 HTTPS 访问"
    case "unauthorized":
      return "账号或登录凭据无效，请重新登录"
    case "rate_limited":
      return "请求过于频繁，请稍后再试"
    case "network":
    case "offline":
      return "当前无法连接服务器，请检查网络后重试"
    default:
      return "操作未完成，请重试"
  }
}

// StrictMode 重挂载及路由切换必须等待上一实例真正释放 Web Lock。
let closing: Promise<void> = Promise.resolve()
export function openSession(onEvent: Parameters<Client["subscribe"]>[0]) {
  const cancel = new AbortController()
  const opened = closing.then(async () => {
    const { signal } = cancel
    signal.throwIfAborted()
    const worker = await webRuntime()
    if (!navigator.locks || !navigator.storage?.getDirectory)
      throw Error("web_storage_unavailable")
    const identity = await worker.auth.restore(signal)
    const sdk: typeof import("@sdk") = await import(
      /* @vite-ignore */ base + "typescript/index.js"
    )
    signal.throwIfAborted()
    const client = await sdk.createClient({
      ...identity,
      online: navigator.onLine,
      host: worker.host,
    })
    try {
      signal.throwIfAborted()
      client.subscribe(onEvent)
      await client.start()
      return { client, identity }
    } catch (e) {
      await client.close()
      throw e
    }
  })
  return {
    opened,
    close() {
      cancel.abort()
      closing = opened.then((s) => s.client.close()).catch(() => {})
    },
  }
}
