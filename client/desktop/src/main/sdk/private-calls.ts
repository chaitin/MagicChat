import { randomUUID } from "node:crypto"
import type { BrowserWindow } from "electron"
import type { IntegrationClient } from "../../../../integrations/typescript/integrations"
import type { RTCMediaPort } from "../../../../integrations/typescript/meeting-media"
import { ACCOUNT_DATA_CHANNELS, type RTCRequestInput } from "../../shared/account-data"
import { AuthFailure, isRecord } from "../../shared/auth"
import type { Accounts } from "./office-host"
import { privateCallMedia } from "./private-call-media"

/** Binds renderer media effects to the account-owned integration Core. */
export function privateCalls(
  accounts: Accounts,
  main: () => BrowserWindow | null,
  integration: (targetId: string) => Promise<IntegrationClient>,
) {
  const authorizeMedia = privateCallMedia(main)
  const microphoneRequests = new Set<() => boolean>()
  let active: { signal: AbortSignal; value: boolean } | undefined
  const entries = new WeakMap<AbortSignal, ReturnType<typeof create>>()
  function create(targetId: string) {
    const scope = accounts.workspace(targetId)
    const pending = new Map<
      string,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >()
    let releaseMedia: (() => unknown) | undefined
    let lease = ""
    const withMicrophone = async (operation: () => Promise<unknown>) => {
      const owner = lease
      const current = () => !!owner && lease === owner && !scope.signal.aborted
      microphoneRequests.add(current)
      try {
        return await operation()
      } finally {
        microphoneRequests.delete(current)
      }
    }
    let stop: (() => void) | undefined
    let detach: (() => void) | undefined
    let feedback:
      | {
          id: string
          disconnected: () => void
          state?: (event: "reconnecting" | "reconnected") => void
        }
      | undefined
    const send = (value: {
      callState?: unknown
      callMedia?: { id: string; op: string; args?: unknown }
    }) => {
      const window = main()
      if (!window || window.isDestroyed()) throw new AuthFailure("closed", "通话窗口已关闭")
      if (value.callMedia) {
        window.webContents.send(ACCOUNT_DATA_CHANNELS.callMedia, {
          targetId,
          callLease: lease,
          ...value.callMedia,
        })
        return
      }
      window.webContents.send(ACCOUNT_DATA_CHANNELS.changed, {
        targetId,
        revision: 0,
        domains: [],
        conversationIds: [],
        callLease: lease,
        ...value,
      })
    }
    const media = (op: string, args?: unknown): Promise<unknown> => {
      if (scope.signal.aborted)
        return op === "disconnect"
          ? Promise.resolve(null)
          : Promise.reject(new AuthFailure("closed", "账号已切换"))
      return new Promise((resolve, reject) => {
        const id = randomUUID()
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new AuthFailure("timeout", "通话媒体操作超时"))
        }, 30000)
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer)
            resolve(value)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
        try {
          send({ callMedia: { id, op, args } })
        } catch (error) {
          pending.get(id)?.reject(error as Error)
          pending.delete(id)
        }
      })
    }
    const ready = integration(targetId).then(async (client) => {
      scope.check()
      stop = client.subscribe((event) => {
        if (scope.signal.aborted) return
        if (event.name === "meeting.state") {
          const state = event.data
          active = {
            signal: scope.signal,
            value:
              (state.selected?.kind === "call" && state.selected.status !== "ended") ||
              state.sessions.some(
                (session) => session.kind === "call" && state.incomingIds?.includes(session.id),
              ),
          }
          send({ callState: state })
        }
      })
      detach = client.meetings.attachMedia({
        requestPermissions: async (video) => {
          if (video) throw new Error("audio_only")
          await withMicrophone(() => media("permissions", { video: false }))
        },
        connect: async (result, disconnected, state) => {
          releaseMedia?.()
          const release = authorizeMedia(result)
          releaseMedia = release
          feedback = { id: randomUUID(), disconnected, state }
          try {
            await media("connect", { result, feedbackId: feedback.id })
          } catch (error) {
            release()
            if (releaseMedia === release) releaseMedia = undefined
            throw error
          }
        },
        disconnect: async () => {
          releaseMedia?.()
          releaseMedia = undefined
          feedback = undefined
          await media("disconnect")
        },
        microphone: async (enabled) => {
          if (enabled) await withMicrophone(() => media("microphone", { enabled }))
          else await media("microphone", { enabled })
        },
        camera: async (enabled) => {
          if (enabled) throw Error("audio_only")
        },
        screen: async (enabled) => {
          if (enabled) throw Error("audio_only")
        },
      } satisfies RTCMediaPort)
      const deviceId = randomUUID()
      await client.meetings.configureNative({ deviceId, ringDeviceId: deviceId })
      scope.check()
      return client
    })
    scope.signal.addEventListener(
      "abort",
      () => {
        stop?.()
        releaseMedia?.()
        releaseMedia = undefined
        detach?.()
        pending.forEach(({ reject }) => reject(new AuthFailure("closed", "账号已切换")))
        pending.clear()
      },
      { once: true },
    )
    return {
      ready,
      pending,
      claim(value: string) {
        lease = value
      },
      current(value: unknown) {
        return value === lease
      },
      notify(id: unknown, event: unknown) {
        if (feedback?.id !== id) return
        if (event === "disconnected") feedback?.disconnected()
        if (event === "reconnecting" || event === "reconnected") feedback?.state?.(event)
      },
    }
  }
  const request = async (input: RTCRequestInput) => {
    if (input.method !== "POST") throw new AuthFailure("invalid_request", "通话命令无效")
    const scope = accounts.workspace(input.targetId)
    let entry = entries.get(scope.signal)
    if (!entry) {
      entry = create(input.targetId)
      entries.set(scope.signal, entry)
    }
    const body = input.body ?? {}
    const command = input.path.slice("/rtc/call/".length)
    if (command === "start" && typeof body.lease === "string") entry.claim(body.lease)
    if (
      (command === "start" || command === "stop") &&
      typeof body.lease === "string" &&
      !entry.current(body.lease)
    )
      return null
    if (command === "media-event") {
      entry.notify(body.id, body.event)
      return null
    }
    if (command === "media-result") {
      const pending = typeof body.id === "string" ? entry.pending.get(body.id) : undefined
      if (!pending) throw new AuthFailure("invalid_request", "媒体操作已失效")
      entry.pending.delete(body.id as string)
      if (body.error) pending.reject(new Error("media_failed"))
      else pending.resolve(body.value)
      return null
    }
    const client = await entry.ready
    scope.check()
    if (
      (command === "start" || command === "stop") &&
      typeof body.lease === "string" &&
      !entry.current(body.lease)
    )
      return null
    const control = client.meetings.control
    let result: unknown
    switch (command) {
      case "start":
        result = await control.start()
        break
      case "stop":
        result = await control.stop()
        break
      case "begin":
        if (typeof body.conversationId !== "string")
          throw new AuthFailure("invalid_request", "会话无效")
        result = await control.begin({ conversationId: body.conversationId }, "audio")
        break
      case "accept":
      case "reject":
      case "open":
      case "join":
        if (typeof body.sessionId !== "string") throw new AuthFailure("invalid_request", "通话无效")
        result = await control[command](body.sessionId)
        break
      case "takeover":
        result = await control.takeover()
        break
      case "rejoin":
        result = await control.rejoin()
        break
      case "leave":
        result = await control.leave()
        break
      case "microphone":
        result = await control.toggleMicrophone()
        break
      case "close":
        result = await control.close()
        break
      case "refresh":
        result = await control.refresh()
        break
      default:
        throw new AuthFailure("invalid_request", "通话命令无效")
    }
    scope.check()
    return isRecord(result) ? result : null
  }
  return Object.assign(request, {
    isActive: () => !!active && !active.signal.aborted && active.value,
    mayUseMicrophone: () => [...microphoneRequests].some((current) => current()),
  })
}
