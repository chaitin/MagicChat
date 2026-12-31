import assert from "node:assert/strict"
import test from "node:test"
import { privateCallMedia } from "../src/main/sdk/private-call-media.ts"

function fixture() {
  let intercept: any
  const window = {
    isDestroyed: () => false,
    webContents: {
      id: 7,
      session: {
        webRequest: {
          onBeforeSendHeaders(_filter: unknown, handler: unknown) {
            intercept = handler
          },
        },
      },
    },
  }
  let current: typeof window | null = window
  const grant = privateCallMedia(() => current as any)
  const request = (url: string, owner = 7) => {
    let result: any
    intercept(
      {
        url,
        webContentsId: owner,
        requestHeaders: { Origin: "file://", Cookie: "browser", "Sec-WebSocket-Version": "13" },
      },
      (value: unknown) => {
        result = value
      },
    )
    return result.requestHeaders
  }
  return {
    grant,
    request,
    close: () => {
      current = null
    },
  }
}
const result = (token = "native-token") => ({ livekit_url: "wss://meet.example/", token }) as any

test("native media headers are limited to the granted token, path, origin and window", () => {
  const f = fixture()
  f.grant(result())
  assert.deepEqual(f.request("wss://meet.example/rtc/v1?access_token=native-token"), {
    "Sec-WebSocket-Version": "13",
  })
  assert.deepEqual(f.request("wss://meet.example/rtc?access_token=native-token"), {
    "Sec-WebSocket-Version": "13",
  })
  for (const url of [
    "wss://other.example/rtc/v1?access_token=native-token",
    "wss://meet.example:8443/rtc/v1?access_token=native-token",
    "wss://meet.example/api/v1/events?access_token=native-token",
    "wss://meet.example/rtc/v1?access_token=other",
    "wss://meet.example/rtc/v1",
  ])
    assert.equal(f.request(url).Origin, "file://")
  assert.equal(
    f.request("wss://meet.example/rtc/v1?access_token=native-token", 8).Origin,
    "file://",
  )
})

test("retiring an old grant preserves its replacement and closing the window revokes all grants", () => {
  const f = fixture()
  const old = f.grant(result("old"))
  const next = f.grant(result("next"))
  old()
  assert.equal(f.request("wss://meet.example/rtc/v1?access_token=old").Origin, "file://")
  assert.equal(f.request("wss://meet.example/rtc/v1?access_token=next").Origin, undefined)
  f.close()
  assert.equal(f.request("wss://meet.example/rtc/v1?access_token=next").Origin, "file://")
  next()
})

test("media grants require a credential and a secure or loopback WebSocket endpoint", () => {
  const f = fixture()
  assert.throws(() => f.grant({ ...result(), token: "" }))
  for (const url of [
    "https://meet.example/rtc",
    "ws://meet.example/rtc",
    "wss://user:password@meet.example/rtc",
    "wss://meet.example/rtc?extra=1",
  ])
    assert.throws(() => f.grant({ ...result(), livekit_url: url }))
  const release = f.grant({ ...result(), livekit_url: "ws://127.0.0.1:9000/" })
  assert.equal(f.request("ws://127.0.0.1:9000/rtc?access_token=native-token").Origin, undefined)
  release()
  assert.equal(f.request("ws://127.0.0.1:9000/rtc?access_token=native-token").Origin, "file://")
})

test("a media base path grants only the SDK signaling routes below that prefix", () => {
  const f = fixture()
  f.grant({ ...result(), livekit_url: "wss://meet.example/media/" })
  assert.equal(f.request("wss://meet.example/media/rtc/v1?access_token=native-token").Origin, undefined)
  assert.equal(f.request("wss://meet.example/rtc/v1?access_token=native-token").Origin, "file://")
  assert.equal(f.request("wss://meet.example/media?access_token=native-token").Origin, "file://")
})
