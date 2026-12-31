// Self-contained so the driver can install the same observer in the media popup.
export function observeRtcPresentation(document, deadlineUTC) {
  const clock = document.defaultView
  const start = clock.performance.now()
  const end = start + Math.max(0, deadlineUTC - clock.Date.now())
  const observers = []
  const rows = []
  let done = false
  for (const video of document.querySelectorAll('video')) {
    const row = {
      label: video.getAttribute('aria-label'),
      trackIdentifier: video.srcObject?.getVideoTracks?.()[0]?.id,
      samples: [], frozenMs: 0, longestGapMs: 0, callbackCount: 0,
      observedStartNow: start, observedEndNow: start,
    }
    rows.push(row)
    let last = start, frames = 0, origin, metadata = {}, callback
    const sample = now => {
      const quality = video.getVideoPlaybackQuality()
      row.observedEndNow = now
      const item = { ...metadata, now, frames, width: video.videoWidth,
        height: video.videoHeight, totalVideoFrames: quality.totalVideoFrames,
        droppedVideoFrames: quality.droppedVideoFrames }
      if (row.samples.at(-1)?.now === now) row.samples[row.samples.length - 1] = item
      else row.samples.push(item)
    }
    const gap = now => {
      const elapsed = now - last
      row.longestGapMs = Math.max(row.longestGapMs, elapsed)
      if (elapsed >= 500) row.frozenMs += elapsed
    }
    const next = (now, meta) => {
      if (done || now >= end) return
      gap(now)
      last = now
      origin ??= meta.presentedFrames - 1
      frames = meta.presentedFrames - origin
      row.callbackCount++
      metadata = { mediaTime: meta.mediaTime, processingDuration: meta.processingDuration,
        presentationTime: meta.presentationTime, expectedDisplayTime: meta.expectedDisplayTime,
        captureTime: meta.captureTime, receiveTime: meta.receiveTime }
      callback = video.requestVideoFrameCallback(next)
    }
    sample(start)
    callback = video.requestVideoFrameCallback(next)
    observers.push({ sample, finish(now) {
      gap(now) // Include a freeze that never produces another callback.
      sample(now)
      video.cancelVideoFrameCallback?.(callback)
    } })
  }
  const finish = () => {
    if (done) return rows
    done = true
    clock.clearInterval(timer)
    clock.clearTimeout(timeout)
    const now = Math.min(end, clock.performance.now())
    for (const observer of observers) observer.finish(now)
    return rows
  }
  const timer = clock.setInterval(() => {
    const now = Math.min(end, clock.performance.now())
    for (const observer of observers) observer.sample(now)
    if (now >= end) finish()
  }, 1000)
  const timeout = clock.setTimeout(finish, Math.max(0, end - start))
  return { rows, finish }
}
