import type { Client, ResourceHandle } from '@magicchat/client-sdk'
import { readMessageBody, type Message } from '@magicchat/client-sdk/messages'
import { createPreferences, type PreferenceBackend } from '@magicchat/client-sdk/preferences'
declare const client: Client, row: Message, host: PreferenceBackend, id: string
if (row.sendStatus === 'sent') {
  row.id.toLowerCase()
  row.seq.toFixed()
} else {
  row.clientMessageId.toLowerCase()
  // @ts-expect-error 待发/失败消息没有可推进已读的服务端序号
  row.seq.toFixed()
}
const editor = await client.drafts.open(id)
const snapshot = editor.current()
await editor.send(snapshot, (draft) => ({ type: 'text', content: draft.text }))
// @ts-expect-error 禁止不绑定草稿快照的旧式提交
await editor.send({ type: 'text', content: '旧正文' })
const held: ResourceHandle | null = await client.avatars.acquire('user', id)
await held?.release()
await createPreferences(host).account(id).get('preview')
const body = readMessageBody(row.body)
if (body?.type === 'voice') body.durationMs?.toFixed()
