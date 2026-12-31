import assert from "node:assert/strict"
import test from "node:test"
import { AudioFocusManager } from "../src/domain/audio/audio-focus.ts"
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test("call waits for pending recording configuration and microphone release", async () => {
  const focus = new AudioFocusManager()
  const gate = deferred()
  const started = deferred()
  const steps: string[] = []
  const recording = await focus.acquire("recording", async () => {
    steps.push("stop-microphone")
  })
  const configuring = recording.run(async () => {
    steps.push("record-config")
    started.resolve()
    await gate.promise
    steps.push("record-ready")
  })
  await started.promise
  const joining = focus.acquire("call", async () => {})
  assert.equal(recording.current(), false)
  await assert.rejects(
    focus.acquire("playback", async () => {}),
    /通话/,
  )
  gate.resolve()
  await configuring
  const call = await joining
  await call.run(async () => {
    steps.push("call-start")
  })
  assert.deepEqual(steps, [
    "record-config",
    "record-ready",
    "stop-microphone",
    "call-start",
  ])
  call.release()
  assert.equal(focus.callActive(), false)
})
test("rapid replacements preserve the cleanup barrier through every reservation", async () => {
  const focus = new AudioFocusManager()
  const gate = deferred()
  const steps: string[] = []
  await focus.acquire("playback", async () => {
    steps.push("pause-start")
    await gate.promise
    steps.push("pause-end")
  })
  const recording = focus
    .acquire("recording", async () => {
      steps.push("cancel-record")
    })
    .catch(() => null)
  const call = focus.acquire("call", async () => {})
  await Promise.resolve()
  assert.equal(focus.callActive(), true)
  gate.resolve()
  assert.equal(await recording, null)
  const lease = await call
  await lease.run(async () => {
    steps.push("call-start")
  })
  assert.deepEqual(steps, [
    "pause-start",
    "pause-end",
    "cancel-record",
    "call-start",
  ])
})
test("release retains the barrier for an in-flight native operation", async () => {
  const focus = new AudioFocusManager()
  const gate = deferred()
  const started = deferred()
  const steps: string[] = []
  const first = await focus.acquire("playback", async () => {
    steps.push("pause")
  })
  const running = first.run(async () => {
    started.resolve()
    await gate.promise
    steps.push("old-done")
  })
  await started.promise
  first.release()
  const joining = focus.acquire("call", async () => {})
  gate.resolve()
  await running
  await joining
  assert.deepEqual(steps, ["old-done", "pause"])
})
test("late mode resets from a preempted recorder cannot modify call audio", async () => {
  const focus = new AudioFocusManager()
  const old = await focus.acquire("recording", async () => {})
  const call = await focus.acquire("call", async () => {})
  let writes = 0
  await old.run(async () => {
    writes++
  })
  old.release()
  assert.equal(writes, 0)
  assert.equal(call.current(), true)
  call.release()
  const playback = await focus.acquire("playback", async () => {})
  assert.equal(playback.current(), true)
})
test("native cleanup failure prevents call activation and releases its reservation", async () => {
  const focus = new AudioFocusManager()
  await focus.acquire("recording", async () => {
    throw new Error("microphone busy")
  })
  await assert.rejects(
    focus.acquire("call", async () => {}),
    /microphone busy/,
  )
  assert.equal(focus.callActive(), false)
  await assert.rejects(focus.acquire("call", async () => {}), /microphone busy/)
})
