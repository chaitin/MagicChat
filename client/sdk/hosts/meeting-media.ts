import type { Frame } from './common/protocol.js'
import type { RTCJoinResult, RTCMediaPort } from '../typescript/meeting-media.js'

/** Executes Core-selected media effects. No service requests or call decisions. */
export function meetingMediaExecutor(post: (frame: Frame) => void) {
  let media: RTCMediaPort | undefined
  let binding = 0
  const bind = (port: RTCMediaPort) => {
    if (media && media !== port) throw new Error('media_already_bound')
    media = port
    const current = ++binding
    return () => {
      if (current !== binding) return
      binding++
      media = undefined
      void port.disconnect().catch(() => {})
    }
  }
  const execute = async (effect: { op: string; args: unknown; epoch: number }) => {
    const port = media
    if (!port) {
      if (effect.op === 'disconnect' || effect.op === 'camera') return null
      throw Object.assign(new Error('media_unavailable'), { code: 'media_unavailable' })
    }
    const current = binding
    const args = effect.args as Record<string, unknown> | null
    switch (effect.op) {
      case 'permissions':
        await port.requestPermissions(args?.video === true)
        break
      case 'connect': {
        const result = effect.args as RTCJoinResult
        const feedback = (event: string, extra = {}) => {
          if (current === binding)
            post({
              t: 'meeting_media',
              value: { epoch: effect.epoch, connectionId: result.connection_id, event, ...extra },
            })
        }
        await port.connect(
          result,
          () => feedback('disconnected'),
          (event) => feedback(event),
          (enabled) => feedback('screen', { enabled }),
        )
        break
      }
      case 'disconnect':
        await port.disconnect()
        break
      case 'microphone':
        await port.microphone(args?.enabled === true)
        break
      case 'camera':
        await port.camera(args?.enabled === true)
        break
      case 'screen':
        await port.screen(args?.enabled === true, args?.audio === true)
        // A dismissed platform chooser is a successful no-op. Return the
        // actual track state so Core does not mark an absent share enabled.
        return typeof port.isScreenSharing === 'function' ? port.isScreenSharing() : null
      case 'screenAudioAllowed':
        await port.screenAudioAllowed?.(args?.enabled === true)
        break
      default:
        throw Object.assign(new Error('unsupported_media_effect'), {
          code: 'unsupported_media_effect',
        })
    }
    return null
  }
  const close = async () => {
    binding++
    const port = media
    media = undefined
    await port?.disconnect().catch(() => {})
  }
  return { bind, execute, close }
}

/** Adds media execution to a full SDK worker Host as an independent capability. */
export function withMeetingMedia(
  host: import('../typescript/common/channel.js').Host,
): import('../typescript/common/channel.js').Host {
  return async (target, receive) => {
    let channel: import('../typescript/common/channel.js').Channel | undefined
    let closed = false
    const media = meetingMediaExecutor((frame) => {
      if (!closed) channel?.post(frame)
    })
    channel = await host(target, (frame) => {
      if (closed) return
      if (frame.t === 'fatal') void media.close()
      if (frame.t !== 'io' || frame.op !== 'meeting_media') {
        receive(frame)
        return
      }
      void media.execute(frame.args as Parameters<typeof media.execute>[0]).then(
        (value) => {
          if (!closed) channel?.post({ t: 'done', id: frame.id, value })
        },
        (error) => {
          if (!closed) channel?.post({ t: 'done', id: frame.id, error: mediaError(error) })
        },
      )
    })
    return {
      ...channel,
      post: (frame) => channel!.post(frame),
      bindMeetingMedia: media.bind,
      close: async () => {
        closed = true
        await media.close()
        await channel!.close()
      },
    }
  }
}
function mediaError(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code
  return 'media_failure'
}
