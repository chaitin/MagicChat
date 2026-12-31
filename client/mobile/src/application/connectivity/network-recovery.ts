import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import type { ConnectionPhase } from "@/components/navigation/connection-title"
import { needsVerification, unavailableNetwork, verifyWorkspace } from "@/application/session/accounts"

type NoticeEvent =
  | "connecting"
  | "ready"
  | "disconnected"
  | "offline"
  | "lost"
  | "available"
  | "synced"
  | "failed"
  | "timeout"

// 没有系统默认网络与套接字暂断不是一回事；重试期间的连接事件不能盖掉明确的断网提示。
export function connectionPhase(current: ConnectionPhase, event: NoticeEvent): ConnectionPhase {
  switch (event) {
    case "lost":
      return "noNetwork"
    case "available":
      return current === "noNetwork" || current === "disconnected" ? "reconnecting" : current
    case "offline":
      return null
    case "connecting":
      if (current === "noNetwork") return current
      return current === "disconnected" || current === "reconnecting" ? "reconnecting" : "connecting"
    case "disconnected":
      return current === "noNetwork" ? current : "disconnected"
    case "ready":
      return current === "noNetwork" ? current : "syncing"
    case "synced":
      return current === "syncing" || current === "syncDelayed" ? null : current
    case "failed":
      return current === "syncing" ? "syncDelayed" : current
    case "timeout":
      if (current === "syncing") return "syncDelayed"
      if (current === "syncDelayed") return null
      return current === "connecting" || current === "reconnecting" ? "disconnected" : current
  }
}

// 网络回调只是唤醒信号。离线冷启动仍走原账号身份复核；正常断线只能请求 SDK 重连，不能擅自打开网络。
export function createNetworkRecovery({
  sdk,
  session,
  foreground,
  busy,
  disconnected,
  verified,
  rejected,
}: {
  sdk: SDKManager
  session: SDKSession
  foreground: () => boolean
  busy: () => boolean
  disconnected: () => boolean
  verified: (session: SDKSession) => void
  rejected: () => Promise<void>
}) {
  let live = true
  let running = false
  let wakePending = false
  let networkChanged = false
  let lastReconnect = -Infinity
  let delay = 3000
  let timer: ReturnType<typeof setTimeout> | undefined
  const current = () => live && sdk.current()?.client === session.client
  function schedule(ms: number) {
    clearTimeout(timer)
    if (current() && foreground()) timer = setTimeout(() => void retry(), ms)
  }
  async function retry() {
    if (!current() || !foreground()) return
    if (running) {
      wakePending = true
      return
    }
    const local = needsVerification(session.client)
    const changed = networkChanged && !local && session.client.state.current().connection === "ready"
    if (!changed) networkChanged = false
    if (!local && !disconnected() && !changed) return
    if (busy()) return schedule(1000)
    networkChanged = false
    running = true
    try {
      if (!local) {
        if (Date.now() - lastReconnect < 3000) return
        lastReconnect = Date.now()
        // 已登录的连接由内核退避；reconnect 不改变用户主动选择的离线状态。
        await session.client.reconnect()
      } else if (await verifyWorkspace(sdk, session)) {
        const next = sdk.current()
        if (live && next?.client === session.client) verified(next)
      }
    } catch (error) {
      if (!current() || !local) return
      if (unavailableNetwork(error)) {
        // 旧请求仍在等待时恢复网络，失败后补一次，不等下一轮退避。
        delay = wakePending ? 3000 : Math.min(delay * 2, 12000)
        schedule(wakePending ? 0 : delay)
      } else {
        live = false
        await rejected()
      }
    } finally {
      running = false
      wakePending = false
    }
  }
  if (needsVerification(session.client)) schedule(delay)
  return {
    wake(changed = false) {
      networkChanged ||= changed
      clearTimeout(timer)
      delay = 3000
      void retry()
    },
    pause() {
      clearTimeout(timer)
      wakePending = false
    },
    close() {
      live = false
      clearTimeout(timer)
    },
  }
}
