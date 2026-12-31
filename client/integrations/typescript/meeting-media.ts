// Public contracts for platform media adapters. Native media objects do not cross WASM.
export type RTCMediaEvent = 'reconnecting' | 'reconnected'
export type RTCPreferences = {
  receive_calls: 'members' | 'friends' | 'nobody'
  do_not_disturb: boolean
  device_ring_enabled?: boolean
}
export function normalizeRTCPreferences(value: unknown): RTCPreferences {
  if (!value || typeof value !== 'object') throw new Error('通话设置响应格式不正确')
  const p = value as Record<string, unknown>
  if (
    !['members', 'friends', 'nobody'].includes(String(p.receive_calls)) ||
    typeof p.do_not_disturb !== 'boolean' ||
    (p.device_ring_enabled !== undefined && typeof p.device_ring_enabled !== 'boolean')
  )
    throw new Error('通话设置响应格式不正确')
  return {
    receive_calls: p.receive_calls as RTCPreferences['receive_calls'],
    do_not_disturb: p.do_not_disturb,
    device_ring_enabled: p.device_ring_enabled !== false,
  }
}

export type RTCMediaMode = 'audio' | 'video'
export type RTCConnection = {
  id: string
  user_id?: string
  principal_id?: string
  kind?: 'user' | 'guest'
  display_name?: string
  identity: string
  generation: number
  status: string
  left_reason?: string
  superseded_by_other_device?: boolean
  connection_phase: 'joining' | 'activating' | 'connected' | 'recovering' | 'left'
  phase_deadline: string | null
  recovery_deadline: string | null
}
export type RTCParticipant = {
  user_id?: string
  principal_id?: string
  kind?: 'user' | 'guest'
  display_name?: string
  role: string
  removed: boolean
  microphone_blocked: boolean
  audio_blocked: boolean
  permission_version: number
  microphone_mute_version?: number
  hand_raised: boolean
  microphone_request_id?: string
  microphone_requested_by?: string
  microphone_request_expires_at?: string | null
}
export type RTCInvitation = {
  id: string
  user_id?: string
  principal_id?: string
  kind?: 'user' | 'guest'
  display_name?: string
  status: string
  expires_at: string
}
export type RTCMeetingDestination = {
  type: 'group' | 'user'
  id: string
  conversation_id: string
}
export type RTCResolvedMeeting = {
  conversationId?: string
  userIds?: string[]
  targets?: RTCMeetingDestination[]
}
export type RTCSession = {
  invited_members?: {
    principal_id: string
    user_id?: string
    conversation_id?: string
    name: string
    avatar?: string
    status: 'ringing' | 'pending' | 'expired' | 'rejected'
    expires_at?: string | null
  }[]
  origin?: 'chat' | 'standalone'
  device_ring_enabled?: boolean
  id: string
  conversation_id: string
  conversation_ids?: string[]
  targeted?: boolean
  kind: 'call' | 'meeting'
  media_mode: RTCMediaMode
  status: string
  version: number
  created_by: string
  locked: boolean
  end_reason: string
  created_at: string
  started_at: string | null
  ended_at: string | null
  deadline: string | null
  members: {
    user_id?: string
    principal_id?: string
    kind?: 'user' | 'guest'
    display_name?: string
    name: string
    avatar?: string
  }[]
  participants: RTCParticipant[]
  connections: RTCConnection[]
  connection: RTCConnection | null
  invitations: RTCInvitation[]
  allowed_actions: string[]
  room_id: string
  server_time: string
  lease: { session_id: string; connection_id: string; status: string } | null
}
export type RTCJoinResult = {
  snapshot: RTCSession
  session_id: string
  version: number
  room_id: string
  connection_id: string
  generation: number
  livekit_url: string
  token?: string
  expires_at: string
  credential_status: 'issued' | 'reuse_connected' | 'unavailable'
  media_policy: {
    sources: string[]
    can_subscribe: boolean
    permission_version: number
  }
}
export type RTCTransport = {
  <T>(path: string, method?: string, body?: Record<string, unknown>, key?: string): Promise<T>
  readonly coreOwnedWrites?: true
}
export type RTCMediaPort = {
  requestPermissions(video: boolean): Promise<void>
  connect(
    result: RTCJoinResult,
    onDisconnect: () => void,
    onStateChange?: (event: RTCMediaEvent) => void,
    onScreenShareChange?: (enabled: boolean) => void,
  ): Promise<void>
  disconnect(): Promise<void>
  microphone(enabled: boolean): Promise<void>
  camera(enabled: boolean): Promise<void>
  screen(enabled: boolean, audio?: boolean): Promise<void>
  isScreenSharing?(): boolean
  screenAudioAllowed?(allowed: boolean): Promise<void>
}
export type RTCState = {
  incomingIds?: string[]
  guestMeetings?: boolean
  recovering: boolean
  mediaActive: boolean
  preferences: RTCPreferences | null
  enabled: boolean
  creationEnabled: boolean
  minimized: boolean
  sessions: RTCSession[]
  selected: RTCSession | null
  busy: boolean
  leaving: boolean
  error: string
  syncError: string
  mutedNotice?: string
  microphone: boolean
  camera: boolean
  screen: boolean
}

export function participantMatches(
  value: {
    principal_id?: string
    participant_id?: string
    user_id?: string
    kind?: string
  },
  actor: string,
) {
  return (
    (value.participant_id ?? value.principal_id ?? value.user_id) === actor ||
    (value.kind !== 'guest' && value.user_id === actor)
  )
}

/** Immutable Rust projection; UI presentation state is added by the view adapter. */
export type RTCCoreState = Omit<RTCState, 'minimized'> & {
  joining: boolean
  serverOffset: number
  origin: string
  configuredOrigin?: string
  moduleEnabled: boolean
  incomingIds?: string[]
  microphoneRequest?: RTCParticipant | null
}
