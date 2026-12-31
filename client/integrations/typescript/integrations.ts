import { openChannel, type Host } from './common/channel.ts'
import type { Options } from './common/types.ts'
import type { Target } from '../hosts/common/protocol.ts'

export type DocumentTarget = { integrationId?: string; resourceId?: string }
export type DocumentWorkspace = {
  url: string
  origins: string[]
  identity_origin: string
  integrations?: string[]
  login_providers?: { key: string; origin: string }[]
  test_cross_site_login?: boolean
}
export type MeetingLaunch = {
  enabled: boolean
  url: string
  identity_origin: string
}
export type MeetingPresence = { id: string; media_mode: 'audio' | 'video' }
export type MeetingTarget = { path?: string; params?: Record<string, string> }
export type ModuleSnapshot = {
  documentsEnabled: boolean
  meetings?: MeetingLaunch
  meetingError?: string
}

/** Pure API adapter. Decisions and account-scoped state stay in the Core. */
export function integrationsAPI(
  call: Awaited<ReturnType<typeof openChannel>>['call'],
  bindMedia?: Awaited<ReturnType<typeof openChannel>>['bindMeetingMedia'],
) {
  return {
    push: {
      register: (input: {
        installationId: string
        grantId: string
        sendToken: string
        expiresAt: string
        platform: 'ios' | 'android'
        ringDeviceId: string
      }) => call<void>('integrations.push.register', input),
      revoke: (input: { installationId: string; grantId: string }) =>
        call<void>('integrations.push.revoke', input),
      resolve: (routeToken: string) =>
        call<{
          conversationId: string
          messageId: string
          rtcSessionId?: string
          rtcInvitationId?: string
        }>('integrations.push.route', { routeToken }),
    },
    modules: {
      get: (o?: Options) => call<ModuleSnapshot>('integrations.modules', {}, o),
      watch: (o?: Options) => call<ModuleSnapshot | null>('integrations.watch', {}, o),
      setForeground: (foreground: boolean) => call<void>('integrations.foreground', { foreground }),
    },
    documents: {
      /** Native hosts only: finish the provider's pending browser login. */
      reauthenticate: (input: { authorizeUrl: string; transaction: string }, o?: Options) =>
        call<{ callbackUrl: string }>('integrations.documents.reauthenticate', input, o),
      workspace: (o?: Options) =>
        call<DocumentWorkspace>('integrations.documents.workspace', {}, o),
      open: (target: DocumentTarget = {}, o?: Options) =>
        call<{ url: string; workspace: DocumentWorkspace }>(
          'integrations.documents.open',
          target,
          o,
        ),
    },
    meetings: {
      presence: {
        watch: () => call<MeetingPresence | null>('integrations.meetings.presence.watch'),
        refresh: () => call<MeetingPresence | null>('integrations.meetings.presence.refresh'),
        stop: () => call<void>('integrations.meetings.presence.stop'),
      },
      attachMedia: (media: import('./meeting-media.ts').RTCMediaPort) => {
        if (!bindMedia) throw new Error('unsupported_media_host')
        return bindMedia(media)
      },
      control: meetingControlAPI(call),
      invalidate: () => call<void>('integrations.meetings.invalidate'),
      configureNative: (input: { deviceId: string; ringDeviceId: string }) =>
        call<void>('integrations.meetings.configure', input),
      request: <T>(path: string, method = 'GET', body?: Record<string, unknown>, key?: string) =>
        call<T>('integrations.meetings.request', { path, method, body, key }),
      close: () => call<void>('integrations.meetings.close'),
      launch: (o?: Options) => call<MeetingLaunch>('integrations.meetings.launch', {}, o),
      open: (target: MeetingTarget = {}, o?: Options) =>
        call<{ url: string; configuration: MeetingLaunch }>(
          'integrations.meetings.open',
          target,
          o,
        ),
    },
    identity: {
      bootstrap: (
        input: { authorizeUrl: string; transaction: string; issuer: string },
        o?: Options,
      ) =>
        call<{ code: string; consume_url: string; expires_at: string }>(
          'integrations.identity.bootstrap',
          input,
          o,
        ),
    },
  }
}

/** Adopt integrations with an existing authenticated Host. This creates no
 * database, IM socket or credential refresh owner. IM Client exposes no integration API. */
export async function createIntegrations(config: Target & { host: Host }) {
  const { serverId, serverUrl, userId, host } = config
  const channel = await openChannel(host, { serverId, serverUrl, userId })
  try {
    await channel.call('integrations.start', { serverId, serverUrl, userId })
  } catch (error) {
    await channel.shutdown(false)
    throw error
  }
  return {
    ...integrationsAPI(channel.call, channel.bindMeetingMedia),
    subscribe: channel.subscribe,
    close: async () => {
      // Shutdown immediately rejects callers and discards all late results.
      await channel.shutdown(false, 'integrations.close')
    },
  }
}
export type IntegrationClient = Awaited<ReturnType<typeof createIntegrations>>

/** Domain commands. Paths, retries and state transitions belong to Rust. */
export function meetingControlAPI(call: Awaited<ReturnType<typeof openChannel>>['call']) {
  const command = <T = void>(name: string, args: Record<string, unknown> = {}) =>
    call<T>('integrations.meetings.control.' + name, args)
  return {
    start: () => command<import('./meeting-media.ts').RTCCoreState>('start'),
    stop: () => command('stop'),
    get: () => command<import('./meeting-media.ts').RTCCoreState>('snapshot'),
    refresh: () => command('refresh'),
    setForeground: (foreground: boolean, stopCamera = false) =>
      command('foreground', { foreground, stopCamera }),
    begin: (
      destination: import('./meeting-media.ts').RTCResolvedMeeting,
      mode: import('./meeting-media.ts').RTCMediaMode,
    ) => command('begin', { destination, mode }),
    open: (sessionId: string) => command('open', { sessionId }),
    select: (sessionId: string) => command('select', { sessionId }),
    accept: (sessionId: string) =>
      command<'accepted' | 'pending' | 'failed' | 'ignored'>('accept', { sessionId }),
    reject: (sessionId: string) => command('reject', { sessionId }),
    join: (sessionId: string) => command('join', { sessionId }),
    joinContext: (contextId: string) => command('joinContext', { contextId }),
    leave: (end = false) => command('leave', { end }),
    takeover: () => command('takeover'),
    rejoin: () => command('rejoin'),
    loadPreferences: () => command('preferences'),
    savePreferences: (preferences: import('./meeting-media.ts').RTCPreferences) =>
      command('savePreferences', preferences),
    toggleMicrophone: () => command('microphone'),
    toggleCamera: () => command('camera'),
    toggleScreen: () => command('screen'),
    requestMicrophone: (userId: string) => command('requestMicrophone', { userId }),
    respondMicrophone: (requestId: string, accepted: boolean) =>
      command('respondMicrophone', { requestId, accepted }),
    update: (body: Record<string, unknown>, userId?: string) => command('update', { body, userId }),
    invite: (targets: import('./meeting-media.ts').RTCMeetingDestination[], sessionId?: string) =>
      command('invite', { targets, sessionId }),
    inviteUsers: (userIds: string[]) => command('invite', { userIds }),
    close: () => command('close'),
    clearError: () => command('clearError'),
  }
}
