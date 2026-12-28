import type { Client, SDKError } from "@sdk"
import { toast } from "sonner"
import { sdkError } from "@/sdk/errors"
import { sdkWriteNeedsReview } from "../../../../../shared/sdk-write"

// 上传是非幂等操作。明确未开始或参数被拒绝时可修正重试，其余未知结果先核对。
export function uploadNeedsConfirmation(error: unknown) {
  const review = sdkWriteNeedsReview(error)
  if (review !== undefined) return review
  // 兼容旧宿主未附执行证据的异常。
  const info = error as Partial<SDKError> | null
  if (
    info?.outcome === "not_started" ||
    info?.category === "validation" ||
    info?.code === "offline"
  )
    return false
  return info?.outcome === "unknown" || info?.retryable !== true
}

export function stickerError(error: unknown) {
  switch (
    (error as Partial<SDKError> | null)?.code ??
    (error instanceof Error ? error.message : "")
  ) {
    case "sticker_limit_reached":
      return "已达到收藏上限，请先移除一些表情"
    case "not_found":
      return "表情不存在或已不可用"
    case "invalid_sticker_name":
      return "表情名称限 1 到 8 个字，不能包含控制字符"
    case "invalid_size":
    case "request_too_large":
      return "表情文件不能超过 512 KiB"
    case "sticker_animation_too_large":
      return "动图帧像素总量过大，请减少帧数或缩小图片"
    case "invalid_request":
      return "请检查表情名称、WebP 格式和图片尺寸"
    case "offline":
      return "当前离线，联网后再管理表情"
    default:
      return sdkError(error)
  }
}

export async function changeFavorite(client: Client, id: string, add: boolean) {
  try {
    const result = add
      ? await client.stickers.add(id)
      : await client.stickers.remove(id)
    if (result.syncPending) toast.info("服务端已保存，请重新打开我的收藏核对")
    else toast.success(add ? "已添加到我的收藏" : "已从我的收藏移除")
  } catch (error) {
    toast.error(
      sdkWriteNeedsReview(error)
        ? "结果未确认，请重新打开我的收藏核对"
        : stickerError(error)
    )
  }
}
