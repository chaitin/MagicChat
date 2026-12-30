import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readMessageBody, readConfirmedBody } from '../dist/typescript/index.js'

test('已确认的媒体使用同一套格式和时长单位，损坏的已确认正文不当作待发件', () => {
  const voice = {
    type: 'voice',
    file_id: 'file-1',
    content_type: 'audio/mp4',
    size_bytes: 42,
    duration_ms: 820,
  }
  assert.deepEqual(readConfirmedBody(voice), readMessageBody(voice))
  assert.equal(readConfirmedBody(bundle(voice)).items[0].body.durationMs, 820)
  for (const invalid of [
    { ...voice, size_bytes: 1.5 },
    { ...voice, duration_ms: 0 },
    { type: 'video' },
    { type: 'image', file_id: '' },
  ]) {
    assert.equal(readConfirmedBody(invalid), undefined)
    assert.equal(readMessageBody(invalid).type, 'unknown')
  }
})

const bundle = (...items) => ({
  type: 'forward_bundle',
  item_count: items.length,
  items: items.map((body) => ({
    body,
    sender_type: 'user',
    sender_name: '甲',
    sent_at: '2026-01-01T00:00:00Z',
    summary: '转发',
  })),
})
test('整棵合并转发按服务端的深度和叶子数限制解析，未知类型保留原始数据', () => {
  const sticker = { type: 'sticker', sticker_id: 'builtin:0001' }
  const batch = bundle(...Array(25).fill(sticker))
  assert.equal(
    readConfirmedBody(bundle(batch, batch)).items[0].body.items[0].body.stickerId,
    sticker.sticker_id,
  )
  assert.equal(readConfirmedBody(bundle(batch, batch, sticker)), undefined)
  assert.equal(readConfirmedBody(batch, { stickers: false }), undefined)
  let nested = sticker
  for (let i = 0; i < 5; i++) nested = bundle(nested)
  assert.ok(readConfirmedBody(nested))
  const tooDeep = bundle(nested)
  assert.deepEqual(readMessageBody(tooDeep), { type: 'unknown', raw: tooDeep })
})
test('公共正文投影区分待发媒体与已确认正文，并保留名片、系统事件和描述', () => {
  const voice = { type: 'voice', duration_ms: '620', transcript: ' 你好 ' }
  assert.equal(readMessageBody(voice).durationMs, 620)
  assert.equal(readMessageBody(voice).transcript, '你好')
  assert.equal(readConfirmedBody(voice), undefined)
  assert.deepEqual(readMessageBody({ type: 'entity_card', entity_type: 'user', entity_id: 'u' }), {
    type: 'entity_card',
    entityType: 'user',
    entityId: 'u',
  })
  const actor = { id: 'a', display_name: '张三' }
  assert.deepEqual(readMessageBody({ type: 'system_event', event: 'group_member_joined', actor }).actor, {
    id: 'a',
    displayName: '张三',
  })
  assert.equal(
    readMessageBody({ type: 'card', description: '说明', title: '标题', url: '/' }).description,
    '说明',
  )
})
