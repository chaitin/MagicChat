import type {
  Client,
  ClientState,
  DraftEditor,
  DraftSubmission,
  SDKError,
  ErrorExecution,
  ErrorRecovery,
} from '@magicchat/client-sdk'
import { createWebPreferences } from '@magicchat/client-sdk/web/preferences'

declare const client: Client, id: string
const editor: DraftEditor = client.drafts.bind(id)
const stop = editor.watch((state, ownEdit) => {
  if (!ownEdit && state.submittingDraft) state.submittingDraft.kind.toLowerCase()
})
await editor.ready
const review: DraftSubmission | undefined = editor.current().pendingReview
if (review) await editor.resolveReview(review, false)
// @ts-expect-error 解除核对必须绑定本次确认的标记，不能仅传恢复开关
await editor.resolveReview(true)
await editor.sendOther('transcript', async () => {})
stop()
await editor.close()
createWebPreferences().sync.getItem('theme')

const snapshot: ClientState = client.state.current()
// @ts-expect-error 状态只读，切换联网必须走 Client 的生命周期入口
snapshot.online = true
const off = client.state.subscribe((state) => {
  if (state.online) state.connection.toUpperCase()
})
off()
declare const failure: SDKError
const previous: 'not_started' | 'unknown' = failure.outcome
const execution: ErrorExecution = failure.execution
const recovery: ErrorRecovery = failure.recovery
const room = await client.conversations.get(id)
room?.historyVisibleFromSeq?.toFixed()
room?.lastMessageAt?.toFixed()
room?.lastEventSeq?.toFixed()
room?.last_mentioned_seq
const item = await client.messages.get(id)
item?.senderId?.toUpperCase()
item?.createdAt?.toFixed()
item?.replyToMessageId?.toLowerCase()
item?.revokedAt?.toFixed()
