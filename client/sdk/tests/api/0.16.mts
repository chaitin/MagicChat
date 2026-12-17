// 旧版允许不判断事件和载荷就读取任意字段。0.17 起需要迁移，不能报告为完全兼容。
import type { Client } from '@dianbao/client-sdk'
import type { Frame } from '@dianbao/client-sdk/runtime'

declare const client: Client, frame: Frame
client.subscribe((event) => {
  if (event.data?.conversationId) String(event.data.conversationId)
})
if (frame.t === 'call') String(frame.args.conversationId)
