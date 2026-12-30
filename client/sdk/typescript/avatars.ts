import type { Call, Options } from './common/types.js'
import { holdResource, type ResourceHandle } from './resources/handle.js'

export type AvatarKind = 'user' | 'group' | 'app'
export type LocalAvatar = {
  kind: AvatarKind
  id: string
  localUri: string
  /** 当前资料指向的新图暂不可用，返回的是同一实体的上一张缓存。 */
  stale?: boolean
  sizeBytes: number
  contentType: string
}
export type AvatarOptions = Options & { cacheOnly?: boolean; refresh?: boolean }

export type HeldAvatar = LocalAvatar & ResourceHandle
export function avatarsAPI(call: Call, lifetime: AbortSignal) {
  let sequence = 0
  return {
    async acquire(kind: AvatarKind, id: string, o?: AvatarOptions): Promise<HeldAvatar | null> {
      const lease = ++sequence
      const value = await call<LocalAvatar | null>(
        'avatars.acquire',
        { kind, id, lease, retain: true, cacheOnly: o?.cacheOnly, refresh: o?.refresh },
        o,
      )
      return value && holdResource(value, lifetime, () => call<void>('avatars.release', { lease }))
    },
    get: (kind: AvatarKind, id: string, o?: AvatarOptions) =>
      call<LocalAvatar | null>('avatars.get', { kind, id, cacheOnly: o?.cacheOnly, refresh: o?.refresh }, o),
    remove: (kind: AvatarKind, id: string) => call<boolean>('avatars.remove', { kind, id }),
    clearCache: () => call<{ removed: number }>('avatars.clear'),
    getUsage: () => call<{ count: number; sizeBytes: number }>('avatars.usage'),
  }
}
