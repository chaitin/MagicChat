import type { Call, Subscribe, Options, OnError } from './common/types.js'
import { watchQuery } from './common/subscription.js'
import { withSource } from './attachments.js'
import type { StorageUsage, CacheClearResult } from './storage.js'

export interface Sticker {
  id: string
  name: string
  url: string
  /** 静态首帧；可能与小静图原址相同。旧资源没有此字段。 */
  thumbnailUrl?: string
}
export interface StickerList {
  initialized: boolean
  builtinItems: Sticker[]
  items: Sticker[]
}
export interface StickerUploadInput {
  name: string
  source: string | Blob
}
export interface LocalSticker {
  id: string
  localUri: string
  sizeBytes: number
  contentType: 'image/webp'
  /** 缩略图不可达时借用已缓存原图，面板需提取静态帧，不能直接播放。 */
  originalFallback?: boolean
}
export interface HeldSticker extends LocalSticker {
  /** 仅在图片解码失败时作废本次拿到的文件，其他持有者仍可使用旧副本。 */
  release(options?: { invalid?: boolean }): Promise<void>
}
export interface StickerChange {
  sticker: Sticker
  /** 服务端已确认但本地未同步，调用 refresh 校准，不要重复上传。 */
  syncPending: boolean
}
export type StickerVariant = 'original' | 'thumbnail'
type ImageOptions = Options & { variant?: StickerVariant }
export type StickerImageOptions = ImageOptions & { cacheOnly?: boolean }

export function stickersAPI(call: Call, subscribe: Subscribe) {
  const list = (o?: Options) => call<StickerList>('stickers.list', {}, o)
  let sequence = 0
  function getImage(id: string, o?: ImageOptions & { cacheOnly?: false }): Promise<LocalSticker>
  function getImage(id: string, o: StickerImageOptions): Promise<LocalSticker | null>
  function getImage(id: string, o?: StickerImageOptions) {
    return call<LocalSticker | null>(
      'stickers.image',
      { id, variant: o?.variant, cacheOnly: o?.cacheOnly },
      o,
    )
  }
  async function acquireImage(id: string, o?: ImageOptions): Promise<HeldSticker> {
    const lease = ++sequence
    const image = await call<LocalSticker>(
      'stickers.image',
      { id, variant: o?.variant, retain: true, lease },
      o,
    )
    let releasing: Promise<void> | undefined
    return {
      ...image,
      release(options) {
        return (releasing ??= call<void>('stickers.release', {
          id,
          lease,
          invalid: options?.invalid,
        }).catch((err) => {
          releasing = undefined
          throw err
        }))
      },
    }
  }
  return {
    list,
    refresh: (o?: Options) => call<StickerList>('stickers.refresh', {}, o),
    watch: (handler: (value: StickerList) => void, onError?: OnError) =>
      watchQuery(subscribe, list, (e) => e.name === 'stickers.changed', handler, onError),
    get: (id: string, o?: Options) => call<Sticker>('stickers.get', { id }, o),
    add: (id: string, o?: Options) => call<StickerChange>('stickers.add', { id }, o),
    upload: ({ name, source }: StickerUploadInput, o?: Options) =>
      withSource({ source, name: 'sticker.webp', contentType: 'image/webp' }, (args) =>
        call<StickerChange>('stickers.upload', { ...args, stickerName: name }, o),
      ),
    remove: (id: string, o?: Options) => call<{ syncPending: boolean }>('stickers.remove', { id }, o),
    getImage,
    acquireImage,
    clearCache: () => call<CacheClearResult>('stickers.clear'),
    getUsage: () => call<StorageUsage>('stickers.usage'),
  }
}
