import { Room, RoomEvent, Track } from 'livekit-client'
import type { RTCJoinResult, RTCMediaPort } from '../typescript/meeting-media.ts'

/** Browser media effects only; admission and call lifecycle remain in Core. */
export class BrowserCallAudio implements RTCMediaPort {
  private room?: Room
  private revision = 0
  private elements = new Set<HTMLMediaElement>()

  async requestPermissions(video: boolean) {
    if (video) throw new Error('audio_only')
    const revision = this.revision
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((track) => track.stop())
    if (revision !== this.revision) throw new Error('closed')
  }

  async connect(
    result: RTCJoinResult,
    onDisconnect: () => void,
    onStateChange?: (event: 'reconnecting' | 'reconnected') => void,
  ) {
    await this.disconnect()
    const revision = this.revision
    const room = new Room({ adaptiveStream: true, dynacast: true })
    this.room = room
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio || this.room !== room) return
      const element = track.attach()
      element.autoplay = true
      element.hidden = true
      document.body.append(element)
      this.elements.add(element)
      void element.play().catch(() => {})
    })
    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const element of track.detach()) {
        element.remove()
        this.elements.delete(element)
      }
    })
    room.on(RoomEvent.Reconnecting, () => onStateChange?.('reconnecting'))
    room.on(RoomEvent.Reconnected, () => onStateChange?.('reconnected'))
    room.on(RoomEvent.Disconnected, () => {
      if (this.room === room) onDisconnect()
    })
    try {
      if (!result.token) throw new Error('credential_unavailable')
      await room.connect(result.livekit_url, result.token, { autoSubscribe: true })
      if (this.room !== room || revision !== this.revision) {
        await room.disconnect()
        throw new Error('closed')
      }
      await room.startAudio()
    } catch (error) {
      await room.disconnect()
      if (this.room === room) await this.disconnect()
      throw error
    }
  }

  async disconnect() {
    this.revision++
    const room = this.room
    this.room = undefined
    for (const element of this.elements) element.remove()
    this.elements.clear()
    await room?.disconnect()
  }

  async microphone(enabled: boolean) {
    if (!this.room) {
      if (enabled) throw new Error('media_unavailable')
      return
    }
    await this.room.localParticipant.setMicrophoneEnabled(enabled)
  }

  async camera(enabled: boolean) {
    if (enabled) throw new Error('audio_only')
  }
  async screen(enabled: boolean) {
    if (enabled) throw new Error('audio_only')
  }
}
