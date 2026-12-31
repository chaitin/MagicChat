import { useEffect, useSyncExternalStore } from "react"
import type { VideoPlayer } from "expo-video"
import { audioFocus, type AudioFocusLease } from "@/domain/audio/audio-focus"

export function useVideoAudioFocus(player: VideoPlayer) {
  const callActive = useSyncExternalStore(
    audioFocus.subscribe,
    audioFocus.callActive,
  )
  useEffect(() => manageVideoAudioFocus(player), [player])
  return !callActive
}

// The SDK owns this mutable player; acquire and release its imperative subscriptions.
function manageVideoAudioFocus(player: VideoPlayer) {
  let preferredMuted = player.muted
  let mutedForFocus = false
  const silence = () => {
    if (!mutedForFocus) preferredMuted = player.muted
    mutedForFocus = true
    player.muted = true
  }
  const muteSubscription = player.addListener("mutedChange", ({ muted }) => {
    // Native events can arrive after focus has already been restored.
    if (!mutedForFocus && player.muted === muted) preferredMuted = muted
  })
  silence()
  let lease: AudioFocusLease | undefined
  let disposed = false
  let claiming = false
  let claimVersion = 0
  const interrupt = async () => {
    if (disposed) return
    silence()
    player.pause()
  }
  const claim = async () => {
    if (lease?.current() || claiming) return
    claiming = true
    const version = ++claimVersion
    // Native controls may initiate playback; silence it until focus is owned.
    silence()
    try {
      const next = await audioFocus.acquire("playback", async () => {
        if (version === claimVersion) await interrupt()
      })
      lease = next
      if (disposed) {
        next.release()
        return
      }
      if (next.current()) {
        player.muted = preferredMuted
        mutedForFocus = false
      }
    } catch {
      if (!disposed) player.pause()
    } finally {
      claiming = false
    }
  }
  const subscription = player.addListener("playingChange", ({ isPlaying }) => {
    if (isPlaying) void claim()
    else if (!claiming) {
      lease?.release()
      lease = undefined
    }
  })
  const enforceCallFocus = () => {
    if (!audioFocus.callActive()) return
    silence()
    player.pause()
  }
  const unsubscribe = audioFocus.subscribe(enforceCallFocus)
  enforceCallFocus()
  if (player.playing) void claim()
  return () => {
    disposed = true
    subscription.remove()
    muteSubscription.remove()
    unsubscribe()
    lease?.release()
  }
}
