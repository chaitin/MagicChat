import type { Call, Subscribe, Options, JsonObject } from './common/types.js'
import { holdResource, type ResourceHandle } from './resources/handle.js'

export type AttachmentStatus =
  | 'not_downloaded'
  | 'queued'
  | 'downloading'
  | 'downloaded'
  | 'failed'
  | 'expired'
export interface AttachmentState {
  fileId: string
  status: AttachmentStatus
  sizeBytes?: number
  downloadedBytes: number
  error?: string
}
export type LocalAttachment = AttachmentState & {
  status: 'downloaded'
  localUri: string
  sizeBytes: number
}
export type HeldAttachment = LocalAttachment & ResourceHandle
export type PendingAttachmentRef = { type: 'pending'; localId: number }
export type AttachmentRef = PendingAttachmentRef | { type: 'remote'; fileId: string }
export type HeldPreview = ResourceHandle & {
  localId: number
  contentType: string
}
export interface UploadInput {
  /** 桌面/原生端传入本地文件路径或 URI；浏览器传入 File 或 Blob。 */
  source: string | Blob
  name?: string
  contentType?: string
}
export interface AttachmentMessage extends UploadInput {
  conversationId: string
  replyToMessageId?: string
  caption?: string
  captionType?: 'text' | 'markdown'
  transcript?: string
  durationMs?: number
}
export type AttachmentKind = 'file' | 'image' | 'video' | 'voice'
export type AttachmentOptions = {
  maxConcurrentDownloads?: number
  maxConcurrentUploads?: number
  maxCacheBytes?: number
}
export type TransferProgress = {
  transferId: string
  direction: 'upload' | 'download'
  bytes: number
  totalBytes: number
}

export function attachmentAPI(call: Call, subscribe: Subscribe, lifetime: AbortSignal) {
  const getStates = (ids: string[], o?: Options) => call<AttachmentState[]>('attachments.states', { ids }, o)
  const getState = async (fileId: string, o?: Options) => (await getStates([fileId], o))[0]
  const get = (fileId: string, o?: Options & { retain?: boolean }) =>
    call<LocalAttachment>('attachments.get', { fileId, retain: o?.retain }, o)
  let sequence = 0
  function acquire(ref: PendingAttachmentRef, o?: Options): Promise<HeldPreview>
  function acquire(ref: { type: 'remote'; fileId: string }, o?: Options): Promise<HeldAttachment>
  function acquire(ref: AttachmentRef, o?: Options): Promise<HeldPreview | HeldAttachment>
  function acquire(ref: string | { type: 'remote'; fileId: string }, o?: Options): Promise<HeldAttachment>
  async function acquire(ref: string | AttachmentRef, o?: Options): Promise<HeldAttachment | HeldPreview> {
    const lease = ++sequence
    const pending = typeof ref !== 'string' && ref.type === 'pending'
    const args =
      typeof ref === 'string'
        ? { fileId: ref, lease }
        : ref.type === 'pending'
          ? { localId: ref.localId, lease }
          : { fileId: ref.fileId, lease }
    const file = await call<LocalAttachment | Omit<HeldPreview, 'release'>>(
      pending ? 'attachments.preview' : 'attachments.get',
      { ...args, retain: true },
      o,
    )
    return holdResource(file, lifetime, () =>
      call<void>(pending ? 'attachments.releasePreview' : 'attachments.release', args),
    )
  }
  function watch(
    fileId: string,
    handler: (state: AttachmentState) => void,
    onError?: (error: unknown) => void,
  ) {
    let active = true,
      seen = false
    const key = fileId.toLowerCase()
    async function deliver(state: AttachmentState) {
      try {
        await handler(state)
      } catch (error) {
        if (active) await onError?.(error)
      }
    }
    const stop = subscribe((e) => {
      if (e.name === 'attachment.changed' && e.data.fileId === key) {
        seen = true
        void deliver(e.data).catch(() => {})
      }
    })
    void getState(key)
      .then(
        (s) => {
          if (active && !seen) return deliver(s)
        },
        (err) => {
          if (active && !seen)
            return onError
              ? onError(err)
              : deliver({ fileId: key, status: 'failed', downloadedBytes: 0, error: err.code ?? 'storage' })
        },
      )
      .catch(() => {})
    return () => {
      active = false
      stop()
    }
  }
  return {
    getState,
    getStates,
    playbackUrl: (fileId: string, o?: Options) => call<string>('attachments.playbackUrl', { fileId }, o),
    get,
    acquire,
    watch,
    /** @deprecated 使用 get。 */
    download: get,
    /** @deprecated 兼容旧版初始快照行为，新代码请用 watch。 */
    subscribe: watch,
    upload: (input: UploadInput, o?: Options) =>
      withSource(input, (args) => call<LocalAttachment>('attachments.upload', args, o)),
    cancel: (fileId: string) => call<boolean>('attachments.cancel', { fileId }),
    remove: (fileId: string) => call<boolean>('attachments.remove', { fileId }),
    getUsage: () => call<{ count: number; sizeBytes: number }>('attachments.usage'),
    clearCache: () => call<{ removed: number }>('attachments.clear'),
    release: (fileId: string) => call<void>('attachments.release', { fileId }),
  }
}

export async function withSource<T>(input: UploadInput, run: (args: JsonObject) => Promise<T>): Promise<T> {
  const { source, ...args } = input
  if (typeof source === 'string') {
    const basename = source.split(/[\\/]/).pop()
    return run({ ...args, source, name: input.name ?? basename })
  }
  const url = URL.createObjectURL(source)
  try {
    return await run({
      ...args,
      source: url,
      name: input.name ?? ('name' in source ? source.name : 'attachment'),
      contentType: input.contentType ?? source.type,
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
