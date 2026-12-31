import type { IntegrationClient } from './integrations.ts'
import type {
  RTCCoreState,
  RTCState,
  RTCMediaPort,
  RTCSession,
  RTCPreferences,
  RTCMeetingDestination,
  RTCResolvedMeeting,
  RTCMediaMode,
} from './meeting-media.ts'
export type * from './meeting-media.ts'

/** View adapter only. Rust owns call state, scheduling, retries and protocol. */
export class RTCController {
  private value: RTCState & Partial<RTCCoreState> = {
    recovering: false,
    mediaActive: false,
    preferences: null,
    enabled: false,
    creationEnabled: false,
    minimized: false,
    sessions: [],
    selected: null,
    busy: false,
    leaving: false,
    error: '',
    syncError: '',
    microphone: false,
    camera: false,
    screen: false,
  }
  private module = { enabled: false, url: '' }
  private listeners = new Set<() => void>()
  private stopped = false
  private stopEvents?: () => void
  private stopMedia?: () => void
  private ready: Promise<IntegrationClient>
  private media: RTCMediaPort
  private closing: Promise<void> = Promise.resolve()
  private generation = 0
  readonly userId: string
  constructor(sdk: Promise<IntegrationClient>, media: RTCMediaPort, userId: string) {
    this.userId = userId
    this.media = media
    this.ready = sdk
    void this.ready.catch(() => {})
  }
  private attach(client: IntegrationClient) {
    this.stopMedia = client.meetings.attachMedia(this.media)
    this.stopEvents = client.subscribe((event) => {
      if (this.stopped) return
      if (event.name === 'meeting.state') {
        const state = event.data
        if (
          this.module.enabled !== state.moduleEnabled ||
          this.module.url !== (state.configuredOrigin ?? state.origin)
        )
          this.module = {
            enabled: state.moduleEnabled,
            url: state.configuredOrigin ?? state.origin,
          }
        this.publish({ ...state, error: message(state.error), syncError: message(state.syncError) })
      } else if (event.name === 'meeting.attention') this.restore()
      else if (event.name === 'meeting.minimize') this.minimize()
    })
  }
  private publish(patch: Partial<RTCState> & Partial<RTCCoreState>) {
    if (this.stopped) return
    this.value = { ...this.value, ...patch }
    this.listeners.forEach((fn) => fn())
  }
  getSnapshot = () => this.value
  getModuleSnapshot = () => this.module
  isJoining = (sessionId: string) =>
    this.value.selected?.id === sessionId && this.value.joining === true
  serverNow = () => Date.now() + (this.value.serverOffset ?? 0)
  localDeadline = (value: string | null | undefined) =>
    value && Number.isFinite(Date.parse(value))
      ? Date.parse(value) - (this.value.serverOffset ?? 0)
      : null
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private async control() {
    return (await this.ready).meetings.control
  }
  start = async () => {
    const generation = ++this.generation
    this.stopped = false
    await this.closing
    const client = await this.ready
    if (this.stopped || generation !== this.generation) return
    if (!this.stopEvents) this.attach(client)
    await client.meetings.control.start()
  }
  stop = () => {
    if (this.stopped) return
    this.stopped = true
    this.generation++
    this.stopEvents?.()
    this.stopEvents = undefined
    this.listeners.clear()
    this.stopMedia?.()
    this.stopMedia = undefined
    this.closing = this.ready.then((client) => client.meetings.control.stop()).catch(() => {})
  }
  refresh = async () => {
    await (await this.control()).refresh()
  }
  setForeground = (foreground: boolean, stopCamera = false) => {
    void this.control()
      .then((control) => control.setForeground(foreground, stopCamera))
      .catch(() => {})
  }
  loadPreferences = async () => {
    await (await this.control()).loadPreferences()
  }
  savePreferences = async (preferences: RTCPreferences) => {
    await (await this.control()).savePreferences(preferences)
  }
  begin = async (conversationId: string, mode: RTCMediaMode) => {
    await (await this.control()).begin({ conversationId }, mode)
  }
  beginResolved = async (resolve: () => Promise<RTCResolvedMeeting>, mode: RTCMediaMode) => {
    await (await this.control()).begin(await resolve(), mode)
  }
  openRecord = async (sessionId: string) => {
    await (await this.control()).open(sessionId)
  }
  select = (session: RTCSession) => {
    void this.control()
      .then((control) => control.select(session.id))
      .catch(() => {})
  }
  minimize = () => this.publish({ minimized: true })
  restore = () => this.publish({ minimized: false })
  clearError = () => {
    void this.control()
      .then((control) => control.clearError())
      .catch(() => {})
  }
  close = () => {
    void this.control()
      .then((control) => control.close())
      .catch(() => {})
  }
  accept = async (session: RTCSession) => (await this.control()).accept(session.id)
  reject = async (session: RTCSession) => {
    await (await this.control()).reject(session.id)
  }
  join = async (session: RTCSession) => {
    await (await this.control()).join(session.id)
  }
  joinContext = async (contextId: string) => {
    await (await this.control()).joinContext(contextId)
  }
  takeover = async () => {
    await (await this.control()).takeover()
  }
  rejoin = async () => {
    await (await this.control()).rejoin()
  }
  leave = async (end = false) => {
    await (await this.control()).leave(end)
  }
  toggleMicrophone = async () => {
    await (await this.control()).toggleMicrophone()
  }
  toggleCamera = async () => {
    await (await this.control()).toggleCamera()
  }
  toggleScreen = async () => {
    await (await this.control()).toggleScreen()
  }
  microphoneRequest = () => this.value.microphoneRequest ?? null
  requestMicrophone = async (userId: string) => {
    await (await this.control()).requestMicrophone(userId)
  }
  respondMicrophoneRequest = async (requestId: string, accepted: boolean) => {
    await (await this.control()).respondMicrophone(requestId, accepted)
  }
  update = async (body: Record<string, unknown>, userId?: string) => {
    await (await this.control()).update(body, userId)
  }
  inviteTargets = async (targets: RTCMeetingDestination[], sessionId?: string) => {
    await (await this.control()).invite(targets, sessionId)
  }
  invite = async (userIds: string[]) => {
    await (await this.control()).inviteUsers(userIds)
  }
}

function message(code: string): string {
  const messages: Record<string, string> = {
    call_active: '请先离开当前通话',
    creation_disabled: '当前不开放新的通话',
    call_deadline: '通话恢复或连接已超时，请查询状态后重新加入',
    acceptance_deadline: '接听已超时，请查询通话状态后重新加入',
    microphone_unavailable: '当前不能开启麦克风',
    microphone_request_expired: '开麦请求已失效，请刷新会议状态',
    audio_only: '语音通话不支持开启摄像头或屏幕共享',
    stale_meeting: '会议状态已变化，请重新选择',
    bad_takeover: '通话接管响应不完整，请刷新后重试',
  }
  return messages[code] ?? code
}
export function rtcErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  if ('code' in error && typeof error.code === 'string' && error.code) return error.code
  if ('name' in error && error.name === 'TimeoutError') return 'timeout'
  if ('kind' in error && error.kind === 'connection') return 'network'
  if (error instanceof TypeError) return 'network'
  return ''
}
/** Presentation selector; the Core supplies authoritative incoming IDs to views. */
export function incomingRTCInvitations(
  sessions: RTCSession[],
  now: number,
  incomingIds?: string[],
): RTCSession[] {
  if (incomingIds) return sessions.filter((s) => incomingIds.includes(s.id))
  return sessions.filter(
    (s) =>
      s.device_ring_enabled !== false &&
      s.allowed_actions.includes('accept') &&
      !['preparing', 'ended'].includes(s.status) &&
      s.invitations.some((i) => i.status === 'pending' && Date.parse(i.expires_at) > now),
  )
}
