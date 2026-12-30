// Chat cards store a stable notification reference, not a meeting runtime.
export type MeetingReference = {
  session_id: string
  purpose: string
  version: number
  kind?: 'call' | 'meeting'
  media_mode?: 'audio' | 'video'
  duration_seconds?: number
}

export type MeetingCard = {
  type: 'card'
  title: string
  description: string
  url: string
  rtc: MeetingReference
}

/** Read structured meeting cards. */
export function normalizeMeetingCard(value: unknown): MeetingCard | undefined {
  if (!value || typeof value !== 'object') return
  const body = value as Record<string, unknown>
  if (
    body.type !== 'card' ||
    typeof body.title !== 'string' ||
    typeof body.description !== 'string' ||
    typeof body.url !== 'string'
  )
    return
  const rtc = normalizeMeetingReference(body.rtc)
  if (!rtc) return
  return { type: 'card', title: body.title, description: body.description, url: body.url, rtc }
}
export function normalizeMeetingReference(value: unknown): MeetingReference | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as Record<string, unknown>
  if (
    typeof item.session_id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(item.session_id) ||
    !['call_started', 'meeting_started', 'session_ended'].includes(String(item.purpose)) ||
    typeof item.version !== 'number' ||
    !Number.isSafeInteger(item.version) ||
    item.version < 1
  )
    return
  return {
    session_id: item.session_id,
    purpose: String(item.purpose),
    version: item.version,
    ...(item.kind === 'call' || item.kind === 'meeting' ? { kind: item.kind } : {}),
    ...(item.media_mode === 'audio' || item.media_mode === 'video'
      ? { media_mode: item.media_mode }
      : {}),
    ...(typeof item.duration_seconds === 'number' &&
    Number.isSafeInteger(item.duration_seconds) &&
    item.duration_seconds >= 0
      ? { duration_seconds: item.duration_seconds }
      : {}),
  }
}
