import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

function fixture() {
  const exports: any = {}
  const scope = new AbortController()
  const sent: any[] = [],
    commands: any[] = []
  let media: any, listener: any
  class Failure extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
  const client = {
    subscribe(fn: any) {
      listener = fn
      return () => {
        listener = undefined
      }
    },
    meetings: {
      attachMedia(value: any) {
        media = value
        return () => {
          void media.disconnect()
        }
      },
      configureNative: async ({
        deviceId,
        ringDeviceId,
      }: {
        deviceId: string
        ringDeviceId: string
      }) => {
        assert.match(deviceId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i)
        assert.equal(ringDeviceId, deviceId)
      },
      control: {
        start: async () => ({ enabled: true }),
        begin: async (...args: any[]) => {
          commands.push(args)
        },
        join: async (sessionId: string) => {
          commands.push(["join", sessionId])
        },
        stop: async () => {
          commands.push("stop")
        },
      },
    },
  }
  runInNewContext(
    ts.transpileModule(
      readFileSync(new URL("../src/main/sdk/private-calls.ts", import.meta.url), "utf8"),
      {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      },
    ).outputText,
    {
      exports,
      setTimeout,
      clearTimeout,
      require(name: string) {
        if (name === "node:crypto") return { randomUUID }
        if (name === "./private-call-media") return { privateCallMedia: () => () => () => {} }
        if (name.endsWith("/auth"))
          return { AuthFailure: Failure, isRecord: (v: any) => v && typeof v === "object" }
        if (name.endsWith("/account-data"))
          return { ACCOUNT_DATA_CHANNELS: { changed: "changed", callMedia: "call-media" } }
        throw Error(name)
      },
    },
  )
  const call = exports.privateCalls(
    {
      workspace(targetId: string) {
        assert.equal(targetId, "account")
        return {
          signal: scope.signal,
          check() {
            if (scope.signal.aborted) throw new Failure("closed", "closed")
          },
        }
      },
    },
    () => ({
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, value: any) =>
          sent.push(channel === "call-media" ? { callMedia: value } : value),
      },
    }),
    async () => client,
  )
  const request = (command: string, body = {}) =>
    call({ targetId: "account", path: "/rtc/call/" + command, method: "POST", body })
  return {
    request,
    sent,
    commands,
    scope,
    mayUseMicrophone: call.mayUseMicrophone,
    media: () => media,
    emit: (data: any) => listener?.({ name: "meeting.state", data }),
  }
}

test("private voice commands retain the direct conversation and forward account-scoped state", async () => {
  const f = fixture()
  await f.request("start")
  await f.request("begin", { conversationId: "direct" })
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0][0].conversationId, "direct")
  assert.equal(f.commands[0][1], "audio")
  assert.equal(Object.keys(f.commands[0][0]).length, 1)
  f.emit({ selected: { kind: "call" } })
  assert.equal(f.sent.at(-1).targetId, "account")
  assert.equal(f.sent.at(-1).callState.selected.kind, "call")
  f.scope.abort()
})

test("joining a reopened private call forwards its existing session id", async () => {
  const f = fixture()
  await f.request("start")
  await f.request("join", { sessionId: "existing" })
  assert.deepEqual(f.commands, [["join", "existing"]])
  await assert.rejects(f.request("join"), { code: "invalid_request" })
  assert.equal(f.commands.length, 1)
  f.scope.abort()
})

test("media effects wait for renderer completion and release pending work on account shutdown", async () => {
  const f = fixture()
  await f.request("start")
  let completed = false
  const microphone = f
    .media()
    .microphone(true)
    .then(() => {
      completed = true
    })
  await Promise.resolve()
  assert.equal(completed, false)
  const effect = f.sent.at(-1).callMedia
  assert.equal(effect.op, "microphone")
  assert.equal(effect.args.enabled, true)
  await f.request("media-result", { id: effect.id })
  await microphone
  assert.equal(completed, true)
  const permissions = f.media().requestPermissions(false)
  const rejected = assert.rejects(permissions, /账号已切换/)
  f.scope.abort()
  await rejected
  assert.equal(f.sent.filter((event) => event.callMedia?.op === "disconnect").length, 0)
})

test("a disconnected old media connection cannot affect a replacement", async () => {
  const f = fixture()
  await f.request("start")
  let old = 0,
    current = 0
  const first = f.media().connect({ connection_id: "one" }, () => old++)
  const effect = f.sent.at(-1).callMedia
  await f.request("media-result", { id: effect.id })
  await first
  const second = f.media().connect({ connection_id: "two" }, () => current++)
  const replacement = f.sent.at(-1).callMedia
  await f.request("media-result", { id: replacement.id })
  await second
  await f.request("media-event", { id: effect.args.feedbackId, event: "disconnected" })
  assert.equal(old, 0)
  assert.equal(current, 0)
  await f.request("media-event", { id: replacement.args.feedbackId, event: "disconnected" })
  assert.equal(current, 1)
  f.scope.abort()
})

test("an old renderer cleanup cannot stop a newly attached renderer", async () => {
  const f = fixture()
  await f.request("start", { lease: "first" })
  await f.request("start", { lease: "second" })
  await f.request("stop", { lease: "first" })
  assert.equal(f.commands.includes("stop"), false)
  await f.request("stop", { lease: "second" })
  assert.equal(f.commands.includes("stop"), true)
  f.scope.abort()
})

test("microphone permission exists only during a current audio effect and ends with its lease", async () => {
  const f = fixture()
  await f.request("start", { lease: "first" })
  assert.equal(f.mayUseMicrophone(), false)
  const permission = f.media().requestPermissions(false)
  assert.equal(f.mayUseMicrophone(), true)
  await f.request("media-result", { id: f.sent.at(-1).callMedia.id })
  await permission
  assert.equal(f.mayUseMicrophone(), false)
  await assert.rejects(f.media().requestPermissions(true), /audio_only/)
  assert.equal(f.mayUseMicrophone(), false)
  const enabling = f.media().microphone(true)
  assert.equal(f.mayUseMicrophone(), true)
  await f.request("start", { lease: "second" })
  assert.equal(f.mayUseMicrophone(), false)
  await f.request("media-result", { id: f.sent.at(-1).callMedia.id })
  await enabling
  const aborted = f.media().requestPermissions(false)
  const rejected = assert.rejects(aborted, /账号已切换/)
  assert.equal(f.mayUseMicrophone(), true)
  f.scope.abort()
  assert.equal(f.mayUseMicrophone(), false)
  await rejected
})
