import type { AttachmentResourceReference, ResolvedResource, ResourceLoadState } from "@/core/resource-models"
import type { SDKSession, HeldFile } from "@/adapters/sdk/contracts"
import { trackResource } from "@/diagnostics/mobile-memory"

type Prepared = { uri: string; dispose?: () => Promise<void> }
type Entry = { cancel: AbortController; result: Promise<ResolvedResource> }

// SDK 以原租约归还，重复归还是幂等的；只保留这个句柄，不重新申请或触发下载。
async function releaseHeld(file: HeldFile, done?: () => void) {
  for (const delay of [0, 100, 400]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    try {
      await file.release()
      done?.()
      return
    } catch (error) {
      const code = (error as { code?: string })?.code
      if (code === "closed" || code === "unauthorized") {
        done?.()
        return
      }
      if (!code || !["busy", "storage", "network", "timeout", "internal_error"].includes(code)) break
    }
  }
  // 未获确认时保留诊断计数，不无限重试，也不向已卸载页面发送事件。
}

// 每个会话独立持有引用，只取消自己的等待，不能停止其他页面的共享下载。
export function createAttachmentScope(
  api: Pick<SDKSession["client"]["attachments"], "acquire">,
  publish: (id: string, state?: ResourceLoadState) => void,
  prepare: (file: HeldFile, ref: AttachmentResourceReference) => Promise<Prepared> = async (file) => ({
    uri: file.localUri,
  }),
) {
  // 失败后没有句柄，但 UI 仍持有错误状态；在离屏时也要一并移除。
  const held = new Map<string, Entry | null>()
  let closed = false
  function drop(id: string) {
    const entry = held.get(id)
    if (!held.delete(id)) return
    entry?.cancel.abort()
    if (!closed) publish(id)
  }
  function ensure(ref: AttachmentResourceReference) {
    const id = ref.fileId
    if (closed) return Promise.reject(Error("closed"))
    const known = held.get(id)
    if (known) return known.result
    const cancel = new AbortController()
    const live = () => !closed && held.get(id)?.cancel === cancel
    let handle: HeldFile | undefined
    let releaseHandle: (() => void) | undefined
    let prepared: Prepared | undefined
    function release() {
      const local = prepared,
        file = handle
      prepared = undefined
      handle = undefined
      void local?.dispose?.().catch(() => {})
      if (file) {
        const done = releaseHandle
        releaseHandle = undefined
        void releaseHeld(file, done)
      }
    }
    const result = Promise.resolve()
      .then(async () => {
        if (!live()) throw Error("closed")
        handle = await api.acquire(id, { signal: cancel.signal })
        releaseHandle = trackResource("attachments")
        if (!live() || handle.fileId !== id || !handle.localUri.startsWith("file:///"))
          throw Error("invalid_attachment")
        prepared = await prepare(handle, ref)
        if (!live()) throw Error("closed")
        cancel.signal.addEventListener("abort", release, { once: true })
        const resource: ResolvedResource = {
          identity: "sdk:" + id,
          source: "cache",
          uri: prepared.uri,
          sizeBytes: handle.sizeBytes,
          mimeType: ref.mimeType,
        }
        publish(id, { status: "ready", resource, error: null })
        return resource
      })
      .catch(() => {
        release()
        if (!live()) throw Object.assign(Error("已取消"), { code: "cancelled" })
        const error = Error("附件暂不可用，请重试。")
        held.set(id, null)
        publish(id, { status: "error", resource: null, error })
        throw error
      })
    held.set(id, { cancel, result })
    publish(id, { status: "loading", resource: null, error: null })
    return result
  }
  return {
    ensure,
    drop,
    keep(ids: ReadonlySet<string>) {
      for (const id of held.keys()) if (!ids.has(id)) drop(id)
    },
    close() {
      closed = true
      for (const id of held.keys()) drop(id)
    },
  }
}
