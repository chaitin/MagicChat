import {
  readMessageBody,
  type Client,
  type AttachmentMessage,
  type SendStatusChanged,
} from '@magicchat/client-sdk'
import { createAccountManager, type NativeAccountBridge } from '@magicchat/client-sdk/mobile'
declare const bridge: NativeAccountBridge
const accounts = createAccountManager({ bridge })
const active = await accounts.restore(undefined, { online: false })
const mobileClient: Client = active.client
await accounts.switchTo(active.account.key)
// @ts-expect-error 账号资料不暴露原生凭据
active.account.session
declare const c: Client, conversationId: string, messageId: string, fileId: string, input: AttachmentMessage
const m = await c.messages.get(messageId)
const body = readMessageBody(m?.body)
if (body?.type === 'text') body.content.trim()
if (body?.type === 'choice') body.options.map((o) => o.label)
c.subscribe((e) => {
  if (e.name === 'message.send_status_changed') {
    const change: SendStatusChanged = e.data
    change.clientMessageId.toLowerCase()
  }
})
await c.messages.react({ conversationId, messageId, text: '赞', reacted: true })
await c.messages.react(conversationId, messageId, '赞', true)
await c.messages.vote({ conversationId, messageId, optionIds: ['a'] })
await c.messages.vote(conversationId, messageId, ['a'])
await c.sync({ conversationIds: [] })
const held = await c.attachments.acquire(fileId)
await held.release()
await c.messages.sendAttachment('voice', { ...input, durationMs: 2300 })
// @ts-expect-error 语音不能缺少时长
await c.messages.sendAttachment('voice', input)
// @ts-expect-error 会话查询没有 full 选项
await c.conversations.get(conversationId, { full: true })
