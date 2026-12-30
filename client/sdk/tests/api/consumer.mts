// 只编译，不运行。同一段业务代码分别绑定到基线和候选包的入口。
import type { Client, HistoryPage, Message } from '@magicchat/client-sdk'
import type { Frame } from '@magicchat/client-sdk/runtime'

declare const client: Client, frame: Frame, page: HistoryPage<Message>
const conversationId = '会话'
const sent: Message = await client.messages.send({
  conversationId,
  body: { type: 'text', content: '资料' },
})
await client.messages.retry(sent.localId)
await client.request<{ registered: boolean }>({ method: 'GET', path: '/push/status' })
client.conversations.watch({ limit: 30 }, (rows) => rows.map((row) => row.unreadCount))
client.contacts.watch({ kind: 'members', groupId: conversationId }, (rows) => rows.map((row) => row.role))
client.subscribe((event) => {
  if (event.name === 'read.confirmed') {
    const n: number = event.data.upToSeq
    void client.conversations.markRead(event.data.conversationId, n)
  }
})
if (frame.t === 'call' && typeof frame.args === 'object' && frame.args && 'conversationId' in frame.args) {
  String(frame.args.conversationId)
}
const items: Message[] = page.items
