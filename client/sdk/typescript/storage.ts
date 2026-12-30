import type { AttachmentKind } from './attachments.js'
import type { Call, Options } from './common/types.js'

export type CachedAttachmentKind = AttachmentKind | 'other'
export type StorageUsage = { count: number; sizeBytes: number }
export type CacheClearResult = { removed: number; skipped: number }
export type AccountStorageUsage = {
  /** 本地已确认消息的 JSON 字节估算，不是 SQLite 文件的物理大小。 */
  history: StorageUsage
  attachments: Record<CachedAttachmentKind, StorageUsage>
  avatars: StorageUsage
  stickers: StorageUsage
}

export function storageAPI(call: Call) {
  return {
    getUsage: (options?: Options) =>
      call<AccountStorageUsage>('storage.usage', {}, { priority: 'low', ...options }),
    clearCache: () => call<CacheClearResult>('storage.clear'),
    // 单独的方法名让旧内核拒绝分项清理，不能忽略筛选条件后误清全部缓存。
    clearAttachments: (kind: CachedAttachmentKind) =>
      call<{ removed: number; skipped: number }>('storage.clearAttachments', { kind }),
  }
}
