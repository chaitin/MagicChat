// A short stable window avoids accepting a single transient clean reading.
export async function observeRtcCleanup({ readStatus, readMedia, timeoutMs,
  stableMs = 2000, intervalMs = 500, now = () => performance.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const started = now()
  let cleanSince
  let status, media
  for (;;) {
    status = await readStatus()
    media = await readMedia()
    const clean = status.active_leases === 0 && status.unconfirmed_rooms === 0 &&
      Array.isArray(media.peers) && media.peers.every(state => state === "closed") &&
      Array.isArray(media.tracks) && media.tracks.every(track => track.readyState === "ended")
    const sampled = now()
    cleanSince = clean ? (cleanSince ?? sampled) : undefined
    const completed = clean && sampled - cleanSince >= stableMs
    if (completed || sampled - started >= timeoutMs) {
      return { completed, observed_seconds: (sampled - started) / 1000,
        max_seconds: timeoutMs / 1000, stable_seconds: stableMs / 1000, status, media }
    }
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - (sampled - started))))
  }
}
