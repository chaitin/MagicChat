import type { AttachmentRef, Client, DraftState } from '@magicchat/client-sdk'
import { desktopResources } from '@magicchat/client-sdk/desktop'

declare const client: Client, conversationId: string, destination: string, ref: AttachmentRef
const editor = await client.drafts.open(conversationId)
const stop = editor.watch((state: DraftState) => state.dirty)
editor.update({ text: '验证' })
const version = await editor.flush()
await client.messages.send({ conversationId, body: { type: 'text', content: '验证' }, consumeDraft: version })
stop()
await editor.close()
const handle = await client.attachments.acquire(ref)
try {
  const { stream } = await desktopResources.openStream(handle, { start: 0, end: 10 })
  stream.destroy()
  await desktopResources.exportTo(handle, destination)
} finally {
  await handle.release()
}
// @ts-expect-error 不能把本地路径传入资源读取 API
await desktopResources.openStream(destination)
// @ts-expect-error 待发引用必须使用本地消息编号
await client.attachments.acquire({ type: 'pending', fileId: '1' })
