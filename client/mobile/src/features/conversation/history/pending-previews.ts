import type { PendingMessage } from "./history"

export function previewTargets(outbox: readonly PendingMessage[]) {
  const ids = new Set<number>()
  // 待发队列已经按 localId 从新到旧排列，文字和其他附件不占用图片窗口。
  for (const row of outbox) {
    if (row.message.body.type === "image") ids.add(row.localId)
    if (ids.size === 12) break
  }
  return ids
}

export function pendingPreviews<T extends { release(): void }>(
  acquire: (id: number, signal: AbortSignal) => Promise<{ localUri: string; release(): Promise<void> }>,
  decode: (uri: string) => Promise<T>,
  publish: (images: ReadonlyMap<number, T>) => void,
) {
  const images = new Map<number, T>()
  const inflight = new Map<number, AbortController>()
  const failed = new Set<number>()
  let targets: ReadonlySet<number> = new Set()
  let closed = false
  async function load(id: number, cancel: AbortController) {
    const { signal } = cancel
    try {
      const file = await acquire(id, signal)
      try {
        if (signal.aborted) return
        const image = await decode(file.localUri)
        if (signal.aborted) {
          image.release()
          return
        }
        images.set(id, image)
        publish(new Map(images))
      } finally {
        await file.release()
      }
    } catch {
      if (!signal.aborted) failed.add(id)
    } finally {
      inflight.delete(id)
      pump()
    }
  }
  function pump() {
    if (closed) return
    for (const id of targets) {
      if (inflight.size >= 2) break
      if (images.has(id) || inflight.has(id) || failed.has(id)) continue
      const cancel = new AbortController()
      inflight.set(id, cancel)
      void load(id, cancel)
    }
  }
  return {
    update(ids: ReadonlySet<number>) {
      if (closed) return
      targets = ids
      for (const [id, cancel] of inflight) if (!ids.has(id)) cancel.abort()
      for (const id of failed) if (!ids.has(id)) failed.delete(id)
      const before = images.size
      // 已交给气泡的 ImageRef 可能仍被原生视图引用，只移除缓存引用，交由 Expo 回收。
      for (const id of images.keys()) if (!ids.has(id)) images.delete(id)
      if (images.size !== before) publish(new Map(images))
      pump()
    },
    close() {
      closed = true
      for (const cancel of inflight.values()) cancel.abort()
      images.clear()
    },
  }
}
