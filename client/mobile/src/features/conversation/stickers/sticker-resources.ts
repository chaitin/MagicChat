import type { HeldSticker, SDKClient, StickerList, StickerVariant } from "@/adapters/sdk/contracts"
import { sdkWriteNeedsReview } from "../../../../../shared/sdk-write"

export type StickerAPI = Pick<SDKClient["stickers"], "watch" | "refresh" | "acquireImage">
export type StickerFavoriteAPI = Pick<SDKClient["stickers"], "add" | "refresh">
export type StickerPicker = { api: StickerAPI; send: (id: string) => Promise<boolean> }
export type Catalog = { list?: StickerList; busy: boolean; error?: string }

export function stickerError(error: unknown) {
  if (sdkWriteNeedsReview(error) ?? (error as { outcome?: string })?.outcome === "unknown")
    return "操作结果未确认，请重新打开我的收藏核对"
  return stickerQueryError(error)
}

function stickerQueryError(error: unknown) {
  switch ((error as { code?: string })?.code) {
    case "offline": return "当前离线，联网后再试"
    case "not_found": return "表情已不可用"
    case "sticker_limit_reached": return "收藏已满，请在网页端管理收藏"
    case "forbidden": return "暂无权限操作此表情"
    default: return "表情同步失败，请重试"
  }
}

// 每次展开面板共享一次订阅和刷新；刷新失败不丢弃可用的本地列表。
export function watchStickerCatalog(api: StickerAPI, publish: (value: Catalog) => void) {
  const lifetime = new AbortController()
  let state: Catalog = { busy: false }
  let stop: (() => void) | undefined
  function update(patch: Partial<Catalog>) {
    if (lifetime.signal.aborted) return
    state = { ...state, ...patch }
    // 离线失败可能早于本地首个快照。先等订阅读完缓存，避免短暂闪出重试提示。
    if (stop && !state.list && !state.busy) return
    publish(state)
  }
  async function refresh() {
    if (state.busy || lifetime.signal.aborted) return
    update({ busy: true, error: undefined })
    try {
      // 刷新和收藏变化都会触发 SDK 重读。只有订阅发布列表，避免迟到的刷新回执覆盖新收藏。
      stop ??= api.watch((list) => update({ list }), (error) => {
        stop?.()
        stop = undefined
        update({ error: stickerQueryError(error) })
      })
      await api.refresh({ signal: lifetime.signal })
      update({ busy: false })
    } catch (error) {
      update({ busy: false, error: stickerQueryError(error) })
    }
  }
  void refresh()
  return { refresh, close() { lifetime.abort(); stop?.() } }
}

export async function addStickerFavorite(api: StickerFavoriteAPI, id: string) {
  const result = await api.add(id)
  if (result.syncPending) {
    // 写操作已在服务端成功，只校准目录，绝不重放写操作。
    try { await api.refresh() } catch { return "已保存，稍后请重新打开我的收藏核对" }
  }
  return "已添加到我的收藏"
}

// 每个可见位置独立持有句柄；释放之后不能继续使用旧 URI。
export function requestSticker(
  api: Pick<StickerAPI, "acquireImage">,
  id: string,
  variant: StickerVariant,
  publish: (image: HeldSticker | null) => void,
) {
  const controller = new AbortController()
  let held: HeldSticker | undefined
  function release(invalid = false) {
    const image = held
    held = undefined
    if (image) void image.release(invalid ? { invalid: true } : undefined).catch(() => {})
  }
  void api.acquireImage(id, { variant, signal: controller.signal }).then(
    (image) => {
      held = image
      if (controller.signal.aborted) return release()
      if (image.id !== id || !image.localUri.startsWith("file:///")) {
        release()
        publish(null)
      } else publish(image)
    },
    () => { if (!controller.signal.aborted) publish(null) },
  )
  return {
    invalid() {
      if (!held || controller.signal.aborted) return
      release(true)
      publish(null)
    },
    close() { controller.abort(); release() },
  }
}
