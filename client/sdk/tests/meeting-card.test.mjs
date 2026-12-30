import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeMeetingCard } from '../dist/typescript/meeting-reference.js'
import { readMessageBody } from '../dist/typescript/messages.js'

const rtc = {
  session_id: '11111111-1111-4111-8111-111111111111',
  purpose: 'session_ended',
  version: 2,
  kind: 'meeting',
  media_mode: 'video',
  duration_seconds: 125,
}
const card = {
  type: 'card',
  title: '视频会议',
  description: '会议结束',
  url: `/meetings/${rtc.session_id}`,
  rtc,
}

test('meeting cards preserve their structured body without mutating raw records', () => {
  const before = structuredClone(card)
  assert.deepEqual(normalizeMeetingCard(card), card)
  assert.deepEqual(readMessageBody(card), card)
  assert.deepEqual(card, before)
})
test('ordinary text and invalid references never turn into meeting cards', () => {
  for (const raw of [
    { type: 'text', content: '视频会议' },
    { type: 'text', content: '视频会议', rtc },
    { type: 'text', content: '视频会议', rtc: { ...rtc, session_id: 'invalid' } },
  ]) {
    assert.equal(normalizeMeetingCard(raw), undefined)
    assert.deepEqual(readMessageBody(raw), { type: 'text', content: raw.content })
  }
})

const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
test('resource body projection preserves RTC references and document metadata without changing the raw message', async () => {
  const { readMessageBody } = await import('../dist/typescript/messages.js')
  const raw = {
    type: 'card',
    title: '视频通话',
    description: 'Call ended',
    url: `/meetings/${sessionId}`,
    rtc: {
      session_id: sessionId,
      purpose: 'session_ended',
      version: 2,
      media_mode: 'video',
      duration_seconds: 90,
    },
    extension: { future: true },
  }
  const before = structuredClone(raw)
  const meeting = readMessageBody(raw)
  assert.equal(meeting.type, 'card')
  assert.equal(meeting.rtc.duration_seconds, 90)
  assert.equal(meeting.description, raw.description)
  assert.equal(meeting.url, `/meetings/${sessionId}`)
  assert.deepEqual(readMessageBody(meeting), meeting)
  assert.deepEqual(raw, before)
  const card = readMessageBody({
    type: 'card',
    title: 'Report',
    description: 'Report',
    url: '/documents/external/magicdoc/document-1',
    format: 'docx',
    source: 'upload',
  })
  assert.equal(card.format, 'docx')
  assert.equal(card.source, 'upload')
})
