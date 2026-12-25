import type { SDKEvent } from "@/adapters/sdk/contracts"
import type { ConnectionPhase } from "@/components/navigation/connection-title"
import { connectionPhase } from "@/application/connectivity/network-recovery"

type Link = Extract<SDKEvent, { name: "connection.changed" }>["data"]
const labels: Record<Link, string> = {
  ready: "已连接",
  connecting: "连接中",
  disconnected: "已断线",
  offline: "离线",
}

// 每次账号交接都创建新的投影。只保存数值与显示状态，不在 React 根节点保存事件或消息。
export function createSessionSignals(
  localOnly: boolean,
  timing?: (event: "lost" | "ready" | "reset" | "sync") => void,
) {
  let link: Link | undefined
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
  function receive(event: SDKEvent) {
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
        link = event.data
        if (link === "disconnected") timing?.("lost")
        else if (link === "ready") timing?.("ready")
        else if (link === "offline") timing?.("reset")
        if (link === "ready" || link === "offline") count(link)
        if (!localOnly) phase = connectionPhase(phase, link)
        break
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
    link: () => link,
    label: () => (localOnly ? "本地只读" : labels[link ?? "connecting"]),
    phase: (): ConnectionPhase => (localOnly ? "noNetwork" : phase),
    verified() {
      localOnly = false
      notify()
    },
    network(available: boolean) {
      if (localOnly || link === "offline") return
      phase =
        available && phase === "noNetwork" && link === "ready"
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
