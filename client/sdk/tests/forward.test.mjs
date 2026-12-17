import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, uid, group } from './fixture.mjs'

test('转发按目标提交、支持部分失败，同一幂等键重试不重复入库', async (t) => {
  const row = group(),
    source = uid(),
    invalid = uid(),
    key = uid(),
    mid = uid(),
    user = uid()
  const { start } = await fixture(t, ({ path, body, params }) => {
    if (path.endsWith('/state')) return { conversations: [row] }
    if (path.endsWith('/forward')) {
      assert.equal(body.client_forward_id, key)
      assert.equal(body.mode, 'merged')
      return {
        sent_count: 1,
        failed_count: 1,
        results: [
          {
            status: 'sent',
            conversation_id: row.id,
            messages: [
              {
                conversation_id: row.id,
                id: mid,
                seq: 11,
                body: { type: 'forward_bundle' },
                sender: { id: user, type: 'user' },
              },
            ],
          },
          { status: 'failed', conversation_id: invalid, error: { code: 'forbidden', message: '无权发送' } },
        ],
      }
    }
    if (path.endsWith('/reactions/users'))
      return {
        conversation_id: row.id,
        message_id: mid,
        text: params.get('text'),
        users: [{ id: user, name: '甲' }],
      }
  })
  const c = await start()
  await c.conversations.list()
  const input = {
    clientForwardId: key,
    sourceConversationId: source,
    targetConversationIds: [row.id, invalid],
    mode: 'merged',
    messageIds: [uid(), uid()],
  }
  const first = await c.messages.forward(input)
  assert.equal(first.sentCount, 1)
  assert.equal(first.results[1].error.code, 'forbidden')
  const saved = await c.messages.get(mid)
  await c.messages.forward(input)
  assert.equal((await c.messages.get(mid)).localId, saved.localId)
  assert.equal((await c.messages.listReactionUsers(row.id, mid, '赞+1'))[0].id, user)
})
