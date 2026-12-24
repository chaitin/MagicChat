import { AppState } from "react-native"
import type { AuthenticatedTarget } from "@/core/server-target"
import { traceMobileStartup } from "./mobile-startup"
import { reportMemory } from "./mobile-memory"

export const MOBILE_PERF_ENABLED = process.env.EXPO_PUBLIC_MOBILE_PERF === "1"

const SAMPLE_INTERVAL_MS = 100
const REPORT_INTERVAL_MS = 10_000
const LAG_THRESHOLD_MS = 50

type Sample = { count: number; total: number; max: number }
const samples = new Map<string, Sample>()
const conversationOpenStarts = new Map<string, { at: number; confirmed: boolean }>()
let recording = false
let foreground = 0

function conversationOpenKey(target: AuthenticatedTarget, conversationId: string) {
  return JSON.stringify([target.id, target.url, target.userId, conversationId])
}

export function recordConversationPressIn(target: AuthenticatedTarget, conversationId: string) {
  if (!MOBILE_PERF_ENABLED || !recording) return
  const now = performance.now()
  for (const [key, value] of conversationOpenStarts) {
    if (now - value.at > 30_000) conversationOpenStarts.delete(key)
  }
  conversationOpenStarts.set(conversationOpenKey(target, conversationId), { at: now, confirmed: false })
}

export function recordConversationNavigation(target: AuthenticatedTarget, conversationId: string) {
  if (!MOBILE_PERF_ENABLED || !recording) return
  const key = conversationOpenKey(target, conversationId)
  const current = conversationOpenStarts.get(key)
  conversationOpenStarts.set(key, { at: current?.at ?? performance.now(), confirmed: true })
}

export function recordConversationReady(target: AuthenticatedTarget, conversationId: string, count?: number) {
  if (!MOBILE_PERF_ENABLED || !recording) return
  const key = conversationOpenKey(target, conversationId)
  const start = conversationOpenStarts.get(key)
  if (!start?.confirmed) return
  conversationOpenStarts.delete(key)
  const elapsed = performance.now() - start.at
  if (elapsed < 30_000) {
    recordMobilePerf("conversation.open_to_ready_ms", elapsed)
    traceMobileStartup("conversation.open.ready", { elapsedMs: elapsed, count })
  }
}

// 只为实际触发的翻页创建计时器。返回前台、换会话、失败及未推进的游标都不是成功样本。
export function startHistoryTiming(conversationId: string, cursor: number, oldestId: string) {
  if (!MOBILE_PERF_ENABLED || !recording) return
  const epoch = foreground, start = performance.now()
  return (id: string, next: number | undefined, messages: readonly { id: string; virtualType?: string }[]) => {
    if (!recording || epoch !== foreground || conversationId !== id || next === undefined || next >= cursor) return
    const index = messages.findIndex(m => m.id === oldestId)
    if (index < 0) return
    const count = messages.slice(index + 1).filter(m => !m.virtualType).length
    if (!count) return
    const elapsedMs = performance.now() - start
    recordMobilePerf("conversation.history_page_ms", elapsedMs)
    traceMobileStartup("conversation.history.ready", {elapsedMs, count})
  }
}

// 每个连接实例单独计时。从断线首次通知开始，重试不重置起点；只记录就绪后第一次成功同步。
export function createRecoveryTiming() {
  if (!MOBILE_PERF_ENABLED) return
  let epoch = foreground
  let lost: number | undefined
  let ready: number | undefined
  return (event: "lost" | "ready" | "sync" | "reset") => {
    if (epoch !== foreground || !recording || event === "reset") {
      lost = ready = undefined
      epoch = foreground
    }
    if (!recording) return
    if (event === "lost") {
      ready = undefined
      lost ??= performance.now()
    } else if (event === "ready" && lost !== undefined) {
      ready = performance.now()
      const elapsedMs = ready - lost
      lost = undefined
      recordMobilePerf("realtime.disconnect_to_ready_ms", elapsedMs)
      traceMobileStartup("realtime.reconnected", {elapsedMs})
    } else if (event === "sync" && ready !== undefined) {
      const elapsedMs = performance.now() - ready
      ready = undefined
      recordMobilePerf("realtime.ready_to_first_sync_ms", elapsedMs)
      traceMobileStartup("realtime.first-sync", {elapsedMs})
    }
  }
}

export function recordMobilePerf(name: string, value = 0) {
  if (!MOBILE_PERF_ENABLED || !recording) return
  const sample = samples.get(name) ?? { count: 0, total: 0, max: 0 }
  sample.count += 1
  sample.total += value
  sample.max = Math.max(sample.max, value)
  samples.set(name, sample)
}

export function measureMobilePerf<T>(name: string, work: () => T): T {
  if (!MOBILE_PERF_ENABLED) return work()
  const startedAt = performance.now()
  try {
    return work()
  } finally {
    recordMobilePerf(name, performance.now() - startedAt)
  }
}

export function startMobilePerfMonitoring() {
  if (!MOBILE_PERF_ENABLED) return () => undefined

  let active = AppState.currentState === "active"
  recording = active
  let lastTick = performance.now()
  let lastReport = lastTick
  const subscription = AppState.addEventListener("change", (state) => {
    active = state === "active"
    recording = active
    lastTick = performance.now()
    lastReport = lastTick
    if (!active) {
      foreground++
      samples.clear()
      conversationOpenStarts.clear()
    }
  })
  const timer = setInterval(() => {
    const now = performance.now()
    if (active) {
      const lag = now - lastTick - SAMPLE_INTERVAL_MS
      if (lag >= LAG_THRESHOLD_MS) recordMobilePerf("js.lag_ms", lag)
      if (now - lastReport >= REPORT_INTERVAL_MS) {
        reportMemory()
        if (samples.size > 0) {
          const summary = Array.from(samples, ([name, sample]) =>
            `${name}:n=${sample.count},sum=${sample.total.toFixed(1)},max=${sample.max.toFixed(1)}`
          ).join(" ")
          console.info(`[mobile-perf] ${summary}`)
          samples.clear()
        }
        lastReport = now
      }
    }
    lastTick = now
  }, SAMPLE_INTERVAL_MS)

  return () => {
    clearInterval(timer)
    subscription.remove()
    recording = false
    foreground++
    samples.clear()
    conversationOpenStarts.clear()
  }
}
