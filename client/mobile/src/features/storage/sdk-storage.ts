import type { StorageService, StorageRow } from "./storage-model"
import type { CachedAttachmentKind, SDKClient } from "@/adapters/sdk/contracts"

type Part = CachedAttachmentKind | "media" | "secondary" | "stickers"
const categories: Record<CachedAttachmentKind, string> = {
  image: "图片",
  video: "视频",
  voice: "语音",
  file: "文件",
  other: "其他附件",
}

export function sdkStorage(
  client: Pick<SDKClient, "storage"> & {
    attachments: Pick<SDKClient["attachments"], "clearCache">
    avatars: Pick<SDKClient["avatars"], "clearCache">
    stickers: Pick<SDKClient["stickers"], "clearCache">
  },
  invalidateAvatars?: () => void,
): StorageService<Part> {
  return {
    actions: [{ title: "清理全部缓存", label: "全部缓存", parts: ["media", "secondary", "stickers"] }],
    note: "仅统计当前账号。聊天记录只计算已确认消息的内容大小，不含数据库索引。清理仅移除缓存，保留聊天记录、表情收藏、草稿、待发任务和正在使用的文件。已过期的文件清理后可能无法重新下载。",
    async readUsage(signal) {
      const { history, attachments, avatars, stickers } = await client.storage.getUsage({ signal })
      const rows: StorageRow<Part>[] = [{ label: "聊天记录", ...history, messages: true }]
      let cacheBytes = avatars.sizeBytes + stickers.sizeBytes
      for (const kind of Object.keys(categories) as CachedAttachmentKind[]) {
        const item = attachments[kind]
        rows.push({ label: categories[kind], ...item, clear: kind })
        cacheBytes += item.sizeBytes
      }
      rows.push({ label: "头像缓存", ...avatars, clear: "secondary" })
      rows.push({ label: "表情缓存", ...stickers, clear: "stickers" })
      return { rows, cacheBytes, totalBytes: cacheBytes + history.sizeBytes }
    },
    async clear(parts) {
      const unique = [...new Set(parts)].filter(
        (key) => !parts.includes("media") || !Object.hasOwn(categories, key),
      )
      if (unique.includes("secondary")) invalidateAvatars?.()
      const results = await Promise.allSettled(
        unique.map(async (key) => {
          if (key === "media") return client.attachments.clearCache()
          if (key === "secondary") return client.avatars.clearCache()
          if (key === "stickers") return client.stickers.clearCache()
          if (!Object.hasOwn(categories, key)) throw Error("invalid_kind")
          return client.storage.clearAttachments(key)
        }),
      )
      if (unique.includes("secondary")) invalidateAvatars?.()
      const failed = unique.filter((_, i) => results[i].status === "rejected")
      let skipped = 0
      for (const result of results) {
        if (
          result.status === "fulfilled" &&
          "skipped" in result.value &&
          typeof result.value.skipped === "number"
        )
          skipped += result.value.skipped
      }
      return { failed, ...(skipped ? { skipped } : {}) }
    },
  }
}
