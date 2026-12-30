import type { SDKClient, SDKEvent, SDKState } from "@/adapters/sdk/contracts"
import type { ConnectionPhase } from "@/components/navigation/connection-title"
import { connectionPhase } from "@/application/connectivity/network-recovery"

const labels: Record<SDKState["connection"], string> = {
  ready: "已连接",
  connecting: "连接中",
  disconnected: "已断线",
  offline: "离线",
}

// 每次账号交接都创建新的投影。只保存数值与显示状态，不在 React 根节点保存事件或消息。
export function createSessionSignals(
  state: SDKClient["state"],
  localOnly: boolean,
  timing?: (event: "lost" | "ready" | "reset" | "sync") => void,
) {
  let previous: SDKState | undefined
  let live = true
  let readCycle = 0
  let phase: ConnectionPhase = null
  let reported: boolean | undefined
  let counts = { ready: 0, offline: 0, changes: 0, incoming: 0, synced: 0, foreground: 0, background: 0 }
  let failed = false
  let revision = 0
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((update) => update())
  function count(key: keyof typeof counts) {
    counts = { ...counts, [key]: counts[key] + 1 }
  }
  // SDK 同步交付首值。只记录网络许可被收回的次数，用来丢弃前一轮的业务回执。
  const stop = state.subscribe((snapshot) => {
    if (!live) return
    const last = previous
    previous = snapshot
    if (last?.online && !snapshot.online) readCycle++
    const link = snapshot.connection
    if (last?.connection === link) return
    if (link === "disconnected") timing?.("lost")
    else if (link === "ready") timing?.("ready")
    else if (link === "offline") timing?.("reset")
    if (!localOnly) {
      phase = connectionPhase(phase, link)
      // 只在初次绑定时补上已错过的报告。重连后必须等待新一轮全量事件。
      if (!last && link === "ready" && snapshot.lastFullSync)
        phase = connectionPhase(phase, snapshot.lastFullSync === "complete" ? "synced" : "failed")
    }
    notify()
  })
  function receive(event: SDKEvent) {
    if (!live) return
    switch (event.name) {
      case "messages.changed":
        return count("changes")
      case "notification.incoming":
        return count("incoming")
      case "device.reported":
        if (reported !== event.data.foreground) {
          reported = event.data.foreground
          count(reported ? "foreground" : "background")
        }
        return
      case "outbox.failed":
        revision++
        failed = true
        break
      case "connection.changed":
        // 诊断页统计真实事件次数，不将首值或报告变化额外计数。
        if (event.data === "ready" || event.data === "offline") count(event.data)
        return
      case "sync.completed":
        count("synced")
        if (event.data?.scope !== "all" || !Array.isArray(event.data.failed)) return
        if (!event.data.failed.length) timing?.("sync")
        phase = connectionPhase(phase, event.data.failed.length ? "failed" : "synced")
        break
      case "sync.failed":
        if (event.data?.scope || event.data?.conversationId) return
        phase = connectionPhase(phase, "failed")
        break
      default:
        return
    }
    notify()
  }
  return {
    receive,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    counts: () => counts,
    applicationCycle() {
      const { lifecycle, online } = state.current()
      return live && !localOnly && lifecycle === "active" && online ? readCycle : null
    },
    close() {
      live = false
      stop()
      listeners.clear()
    },
    label: () => (localOnly ? "本地只读" : labels[state.current().connection]),
    phase: (): ConnectionPhase => (localOnly ? "noNetwork" : phase),
    verified() {
      localOnly = false
      notify()
    },
    network(available: boolean) {
      const { online, connection } = state.current()
      if (!live || localOnly || !online) return
      phase =
        available && phase === "noNetwork" && connection === "ready"
          ? null
          : connectionPhase(phase, available ? "available" : "lost")
      notify()
    },
    timeout(expected: ConnectionPhase) {
      if (phase !== expected) return
      phase = connectionPhase(phase, "timeout")
      notify()
    },
    outboxError: () => failed,
    outboxRevision: () => revision,
    confirmEmpty(expected: number) {
      if (revision !== expected) return
      failed = false
      notify()
    },
  }
}
export type SessionSignals = ReturnType<typeof createSessionSignals>
