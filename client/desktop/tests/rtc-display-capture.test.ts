import assert from "node:assert/strict"
import test from "node:test"
import type { DesktopCapturerSource } from "electron"
import {
  createRTCDisplayMediaHandler,
  orderDisplaySources,
} from "../src/main/rtc-display-capture.ts"

const source = { id: "screen:1", name: "Screen" } as DesktopCapturerSource

test("an expired capture callback is invoked once without an unhandled rejection", async () => {
  const handler = createRTCDisplayMediaHandler({
    platform: "darwin",
    isMainFrame: () => true,
    selectSource: async () => undefined,
  })
  let calls = 0
  await handler({} as Parameters<typeof handler>[0], () => {
    calls++
    throw new Error("One-time callback was called more than once")
  })
  assert.equal(calls, 1)
})

test("display chooser lists screens before application windows", () => {
  const sources = [
    { id: "window:1", name: "Chat" },
    { id: "screen:2", name: "Screen 2" },
    { id: "screen:1", name: "Screen 1" },
  ] as DesktopCapturerSource[]
  assert.deepEqual(
    orderDisplaySources(sources).map((item) => item.id),
    ["screen:2", "screen:1", "window:1"],
  )
})
for (const platform of ["win32", "darwin", "linux"]) {
  for (const audioRequested of [true, false])
    test(`display capture honors requested audio on ${platform} (audio=${audioRequested})`, async () => {
      const handler = createRTCDisplayMediaHandler({
        platform,
        isMainFrame: () => true,
        selectSource: async () => source,
      })
      const responses: unknown[] = []
      await handler({ audioRequested } as Parameters<typeof handler>[0], (streams) =>
        responses.push(streams),
      )
      assert.deepEqual(responses, [
        { video: source, ...(platform === "win32" && audioRequested ? { audio: "loopback" } : {}) },
      ])
    })
}
for (const scenario of ["untrusted", "cancel", "error", "frame-changed"])
  test(`display capture rejects ${scenario}`, async () => {
    let mainFrame = scenario !== "untrusted",
      selections = 0
    const handler = createRTCDisplayMediaHandler({
      platform: "win32",
      isMainFrame: () => mainFrame,
      selectSource: async () => {
        selections++
        if (scenario === "cancel") return undefined
        if (scenario === "error") throw new Error("capture unavailable")
        mainFrame = false
        return source
      },
    })
    const responses: unknown[] = []
    await handler({ audioRequested: true } as Parameters<typeof handler>[0], (streams) =>
      responses.push(streams),
    )
    assert.deepEqual(responses, [{}])
    assert.equal(selections, scenario === "untrusted" ? 0 : 1)
  })
