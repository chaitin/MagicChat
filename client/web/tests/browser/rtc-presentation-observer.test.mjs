import assert from 'node:assert/strict'
import { test } from 'vitest'
import { observeRtcPresentation } from './rtc-presentation-observer.mjs'

function harness() {
  let now = 0, pending, sequence = 0
  const timers = new Map()
  const clock = {
    Date: { now: () => now }, performance: { now: () => now },
    setInterval(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms, repeat: ms }); return id },
    setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms }); return id },
    clearInterval(id) { timers.delete(id) }, clearTimeout(id) { timers.delete(id) },
  }
  const video = {
    videoWidth: 640, videoHeight: 360,
    getAttribute: () => 'remote', getVideoPlaybackQuality: () => ({totalVideoFrames: 100, droppedVideoFrames: 0}),
    requestVideoFrameCallback(fn) { pending = fn; return 1 },
    cancelVideoFrameCallback() { pending = undefined },
  }
  const observer = observeRtcPresentation({defaultView: clock, querySelectorAll: () => [video]}, 4000)
  return { observer, timers, frame(time, frames) { now = time; const fn = pending; pending = undefined; fn?.(time, {presentedFrames: frames, mediaTime: time / 1000}) },
    advance(time) {
      while (true) {
        const entry = [...timers.entries()].sort((a,b) => a[1].at-b[1].at)[0]
        if (!entry || entry[1].at > time) break
        const [id, timer] = entry; now = timer.at
        if (timer.repeat) timer.at += timer.repeat; else timers.delete(id)
        timer.fn()
      }
      now = time
    },
  }
}

test('terminal freeze and zero-frame intervals are recorded without a resumed callback', () => {
  const h = harness()
  for (let frame = 0; frame <= 30; frame++) {
    h.advance(frame * 2000 / 30)
    h.frame(frame * 2000 / 30, 100 + frame)
  }
  h.advance(4000)
  const row = h.observer.rows[0]
  assert.equal(row.observedEndNow, 4000)
  assert.equal(row.frozenMs, 2000)
  assert.equal(row.longestGapMs, 2000)
  assert.equal(row.samples.at(-1).frames, row.samples.at(-2).frames)
  assert.equal(h.timers.size, 0)
  const saved = JSON.stringify(row)
  h.observer.finish(); h.frame(5000, 150)
  assert.equal(JSON.stringify(row), saved)
})

test('no callbacks records a full-window freeze, not missing or healthy presentation', () => {
  const h = harness(); h.advance(4000)
  const row = h.observer.rows[0]
  assert.equal(row.frozenMs, 4000)
  assert.equal(row.longestGapMs, 4000)
  assert.equal(row.callbackCount, 0)
  assert.ok(row.samples.every(x => x.frames === 0))
  assert.equal(row.samples.length, 5)
})

test('early failure finalizes only elapsed time and cancels all observation timers', () => {
  const h = harness(); h.advance(1500)
  h.observer.finish()
  assert.equal(h.observer.rows[0].observedEndNow, 1500)
  assert.equal(h.observer.rows[0].frozenMs, 1500)
  assert.equal(h.timers.size, 0)
})

test('a resumed freeze and the final freeze are counted once each', () => {
  const h = harness()
  h.frame(0, 10)
  h.advance(1000); h.frame(1000, 11)
  h.advance(1100); h.frame(1100, 12)
  h.advance(1500); h.observer.finish()
  assert.equal(h.observer.rows[0].frozenMs, 1000)
  assert.equal(h.observer.rows[0].longestGapMs, 1000)
})
