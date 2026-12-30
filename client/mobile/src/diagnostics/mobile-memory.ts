// 只计生命周期，不持有消息、账号、文件、图片或组件的引用。
const enabled = process.env.EXPO_PUBLIC_MOBILE_PERF === "1" && process.env.EXPO_PUBLIC_SDK_CANDIDATE === "1"
const active = { avatars: 0, chatAvatars: 0, avatarFiles: 0, historyPages: 0, historyRows: 0, attachments: 0 }

export function trackResource(kind: keyof typeof active, amount = 1) {
  if (!enabled || !amount) return
  active[kind] += amount
  let released = false
  return () => {
    if (released) return
    released = true
    active[kind] -= amount
  }
}

export function reportMemory() {
  if (!enabled) return
  const snapshot: { jsUsedKiB?: number; jsTotalKiB?: number } = {}
  try {
    // RN 调用 getHeapInfo(false)，不做堆遍历或强制回收。不支持时不能把缺失当成 0。
    const memory = (
      performance as typeof performance & {
        memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number }
      }
    ).memory
    const used = memory?.usedJSHeapSize,
      total = memory?.totalJSHeapSize
    if (typeof used === "number" && Number.isFinite(used) && used >= 0)
      snapshot.jsUsedKiB = Math.round(used / 1024)
    if (typeof total === "number" && Number.isFinite(total) && total > 0)
      snapshot.jsTotalKiB = Math.round(total / 1024)
  } catch {
    /* 平台不提供堆信息时仍可核对页面的资源数。 */
  }
  try {
    console.info("[mobile-memory] " + JSON.stringify({ ...active, ...snapshot }))
  } catch {
    /* 诊断不可影响业务。 */
  }
}
