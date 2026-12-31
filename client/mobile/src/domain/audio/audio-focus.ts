export type AudioFocusKind = "playback" | "recording" | "call"
const priority = { playback: 1, recording: 2, call: 3 }

export type AudioFocusLease = {
  current(): boolean
  run<T>(operation: () => Promise<T>): Promise<T | undefined>
  release(): void
}

/** Reserve before awaiting native cleanup. Late permission/configuration results
 * must check the lease again and cannot reclaim audio from the new owner. */
export class AudioFocusManager {
  private owner: {
    kind: AudioFocusKind
    stop: () => Promise<void>
    pending: Promise<unknown>
    live: boolean
  } | null = null
  private listeners = new Set<() => void>()
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  callActive = () => this.owner?.kind === "call" && this.owner.live
  private changed() {
    this.listeners.forEach((fn) => fn())
  }
  async acquire(
    kind: AudioFocusKind,
    stop: () => Promise<void>,
  ): Promise<AudioFocusLease> {
    const previous = this.owner
    if (previous?.live && priority[previous.kind] > priority[kind])
      throw new Error(
        previous.kind === "call"
          ? "通话期间请先结束通话再录音或播放"
          : "请先结束录音再播放",
      )
    const next = {
      kind,
      stop,
      pending: Promise.resolve() as Promise<unknown>,
      live: true,
    }
    if (previous) previous.live = false
    this.owner = next
    this.changed()
    const current = () => next.live && this.owner === next
    const lease: AudioFocusLease = {
      current,
      run: <T>(operation: () => Promise<T>) => {
        if (!current()) return Promise.resolve(undefined)
        const result = next.pending
          .catch(() => undefined)
          .then(() => (current() ? operation() : undefined))
        next.pending = result
        return result
      },
      release: () => {
        next.live = false
        if (this.owner === next) this.changed()
      },
    }
    next.pending = (async () => {
      await previous?.pending.catch(() => undefined)
      if (previous) await previous.stop()
    })()
    let cleanupComplete = false
    try {
      await next.pending
      cleanupComplete = true
      if (!current()) throw new Error("音频操作已被新的任务替代")
      return lease
    } catch (error) {
      // A failed release remains a dependency of the next request. A retry
      // cannot silently skip a microphone that still reports recording.
      if (!cleanupComplete)
        next.stop = async () => {
          if (previous) await previous.stop()
          await stop()
        }
      lease.release()
      throw error
    }
  }
}

export const audioFocus = new AudioFocusManager()
