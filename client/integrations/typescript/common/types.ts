export type Options = { signal?: AbortSignal; priority?: 'high' | 'normal' | 'low' }
export type Event =
  | { name: 'meeting.presence'; data: import('../integrations.ts').MeetingPresence | null }
  | { name: 'integrations.changed'; data: import('../integrations.ts').ModuleSnapshot }
  | { name: 'meeting.state'; data: import('../meeting-media.ts').RTCCoreState }
  | { name: 'meeting.attention' | 'meeting.minimize'; data: unknown }
  | { name: 'meeting.session'; data: { origin: string } }
  | { name: 'meeting.invalidated'; data: null }
  | { name: 'integrations.failed'; data: { code: string } }
export class SDKError extends Error {
  readonly code: string
  readonly status?: number
  constructor(raw: string) {
    const match = /^http:(\d{3}):([a-z_0-9]+)$/.exec(raw)
    super(match?.[2] ?? raw)
    this.code = this.message
    this.status = match ? Number(match[1]) : undefined
  }
}
