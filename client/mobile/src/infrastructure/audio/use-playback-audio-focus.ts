import { useCallback, useEffect, useRef } from "react"
import type { AudioPlayer } from "expo-audio"
import { audioFocus, type AudioFocusLease } from "@/domain/audio/audio-focus"

export function usePlaybackAudioFocus(player: AudioPlayer) {
  const lease = useRef<AudioFocusLease | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    const listener = player.addListener("playbackStatusUpdate", (status) => {
      if (status.didJustFinish || status.error) {
        lease.current?.release()
        lease.current = null
      }
    })
    return () => {
      mounted.current = false
      listener.remove()
      lease.current?.release()
      lease.current = null
    }
  }, [player])
  return useCallback(
    async (operation: () => Promise<void>) => {
      const next = await audioFocus.acquire("playback", async () => {
        try {
          player.pause()
        } catch {
          /* Native hook may already be disposed. */
        }
      })
      lease.current = next
      if (!mounted.current) {
        next.release()
        return
      }
      try {
        await next.run(operation)
      } catch (error) {
        next.release()
        throw error
      }
    },
    [player],
  )
}
