import { readMessageBody, type Client } from '@magicchat/client-sdk'

declare const c: Client, conversationId: string, messageId: string
const body = readMessageBody((await c.messages.get(messageId))?.body)
if (body?.type === 'sticker') {
  const image = await c.stickers.acquireImage(body.stickerId)
  await image.release()
  const cached = await c.stickers.getImage(body.stickerId, { cacheOnly: true })
  cached?.localUri.toString()
  const thumb = await c.stickers.acquireImage(body.stickerId, { variant: 'thumbnail' })
  await thumb.release()
  const detail = await c.stickers.get(body.stickerId)
  detail.thumbnailUrl?.trim()
  // @ts-expect-error 只支持原图和静态缩略图
  await c.stickers.getImage(body.stickerId, { variant: 'small' })
  await c.messages.sendSticker({ conversationId, stickerId: body.stickerId })
}
const stop = c.stickers.watch((list) => list.items.map((s) => s.name))
stop()
// @ts-expect-error 表情列表永远只读本地，刷新使用独立方法
await c.stickers.list({ refresh: true })
const usage = await c.storage.getUsage()
usage.stickers.sizeBytes.toFixed()
const result = await c.storage.clearCache()
result.skipped.toFixed()
