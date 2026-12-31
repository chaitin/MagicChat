import React, { useEffect, useState } from "react"
import { ActivityIndicator } from "react-native"
import { App } from "expo-router/build/qualified-entry"
import { renderRootComponent } from "expo-router/build/renderRootComponent"
import { Room, RoomEvent } from "livekit-client"
import { prepareProductStorage } from "@/adapters/sdk/reset"
import { openSDKManager } from "@/adapters/sdk/runtime"
import { sdkServerTarget } from "@/adapters/sdk/target"
import { preferenceStrings } from "@/adapters/sdk/preferences"
import { rememberSession } from "@/application/session/account-recovery"
import { savePushDelegation, savePushInstallation } from "@/notifications/push-registration-store"

// This entry is selected only by app-test.init.gradle; the production entry
// remains expo-router/entry. It prepares fixtures, then renders the real App.
const base = process.env.EXPO_PUBLIC_RTC_E2E_URL!
const nonce = process.env.EXPO_PUBLIC_RTC_E2E_NONCE!
if (!base?.startsWith("https://127.0.0.1:") || !nonce) throw new Error("isolated native fixture required")
const headers = { Authorization: `Bearer ${nonce}`, "Content-Type": "application/json" }
const observe = (data: Record<string, unknown>) => fetch(base + "/__rtc-mobile/observe", {
  method: "POST", headers, body: JSON.stringify(data),
}).catch(() => undefined)

// Observe actual SDK connections and RTP stats. No business or media operation
// is synthesized, and no samples or media credentials leave the SDK.
const intervals = new WeakMap<Room, ReturnType<typeof setInterval>>()
const connect = Room.prototype.connect
Room.prototype.connect = async function (url, token, options) {
  let origin = "invalid"
  try { origin = new URL(url).origin } catch {}
  void observe({ event: "connect-attempt", origin })
  try { return await connect.call(this, url, token, options) }
  catch (error) {
    const failure = error as Error & { code?: number; reason?: number }
    // Replace the credential even in SDK messages which include their URL.
    const message = String(failure.message).split(token).join("[redacted]").slice(0, 400)
    void observe({ event: "connect-error", name: failure.name, code: failure.code, reason: failure.reason, message })
    throw error
  }
}
const emit = Room.prototype.emit as (...args: any[]) => boolean
Room.prototype.emit = function (event: any, ...args: any[]) {
  const result = emit.call(this, event, ...args)
  if (event === RoomEvent.Disconnected) {
    clearInterval(intervals.get(this)); intervals.delete(this)
    void observe({ event: "disconnected" })
  }
  if (event !== RoomEvent.Connected) return result
  const room = this
  void room.getSid().then(sid => observe({ event: "connected", sid }))
  const report = async () => {
    let packets = 0
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.audioTrackPublications.values()) {
        const stats = await publication.track?.getRTCStatsReport()
        stats?.forEach(stat => { if (stat.type === "inbound-rtp" && !stat.isRemote) packets += Number(stat.packetsReceived ?? 0) })
      }
    }
    if (packets > 0) void observe({ event: "audio", packets })
  }
  clearInterval(intervals.get(room))
  intervals.set(room, setInterval(() => void report().catch(() => undefined), 500))
  return result
}

async function prepare() {
  const response = await fetch(base + "/__rtc-mobile/bootstrap", { headers })
  if (!response.ok) throw new Error("native fixture unavailable")
  const fixture = await response.json()
  if (!(await prepareProductStorage(() => true))) throw new Error("native storage preparation failed")
  const manager = openSDKManager()
  if (!manager) throw new Error("native SDK unavailable")
  const target = sdkServerTarget({ id: fixture.serverId, url: base })
  const restored = (await manager.list()).some(account => account.userId === fixture.userId && account.serverId === target.serverId && account.serverUrl === target.serverUrl)
  await preferenceStrings.setItem("@magicchat/servers/v1", JSON.stringify({
    customServers: [{ id: fixture.serverId, url: base, name: "RTC native fixture", isBuiltIn: false }],
    recentServerId: fixture.serverId, selectedServerId: fixture.serverId,
  }))
  if (!restored) {
    const session = await manager.login({ ...target, email: fixture.email, password: fixture.password })
    await rememberSession(preferenceStrings, manager, session)
    const future = "2099-01-01T00:00:00.000Z"
    await savePushInstallation({ appVersion: "3.1.0", environment: "development", installationId: fixture.installationId,
      managementToken: "fixture-management-token", platform: "android", provider: "jpush", providerToken: "fixture-registration-token" })
    await savePushDelegation({ accountId: session.account.key, expiresAt: future, grantId: fixture.grantId,
      installationId: fixture.installationId, lastSyncedAt: new Date().toISOString(), platform: "android", privateRegistrationVersion: 3,
      sendToken: "fixture-send-token", status: "registered", target: { id: fixture.serverId, url: base, userId: fixture.userId } })
  }
  await manager.close()
  await observe({ event: "boot", restored })
}

function NativeApplicationTest() {
  const [ready, setReady] = useState(false)
  useEffect(() => { void prepare().then(() => setReady(true)).catch(error => {
    void observe({ event: "startup-error", message: String(error) })
  }) }, [])
  return ready ? <App /> : <ActivityIndicator />
}
renderRootComponent(NativeApplicationTest)
