// Selected only by the simulator acceptance build. It installs an isolated
// test account and renders the production Expo app and media adapters.
import React, { useEffect, useState } from "react"
import { ActivityIndicator, LogBox } from "react-native"
import { ExpoRoot } from "expo-router"
const routes = require.context("../../src/app", true, /^(?:\.\/)(?!(?:(?:(?:.*\+api)|(?:\+html)|(?:\+middleware)))\.[tj]sx?$).*(?:\.ios|\.native)?\.[tj]sx?$/)
import { renderRootComponent } from "expo-router/build/renderRootComponent"
import { Room, RoomEvent } from "livekit-client"
import { prepareProductStorage } from "@/adapters/sdk/reset"
import { openSDKManager } from "@/adapters/sdk/runtime"
import { sdkServerTarget } from "@/adapters/sdk/target"
import { preferenceStrings } from "@/adapters/sdk/preferences"
import { rememberSession } from "@/application/session/account-recovery"

// Development warning banners cover the simulator tab bar; logs remain in Metro.
LogBox.ignoreAllLogs()

const base = process.env.EXPO_PUBLIC_RTC_E2E_URL!
const nonce = process.env.EXPO_PUBLIC_RTC_E2E_NONCE!
if (!base?.startsWith("https://127.0.0.1:") || !nonce) throw new Error("isolated simulator fixture required")
const headers = { Authorization: `Bearer ${nonce}`, "Content-Type": "application/json" }
const observe = (data: Record<string, unknown>) => fetch(base + "/__rtc-mobile/observe", {
  method: "POST", headers, body: JSON.stringify(data),
}).catch(() => undefined)
const intervals = new WeakMap<Room, ReturnType<typeof setInterval>>()
const emit = Room.prototype.emit as (...args: any[]) => boolean
Room.prototype.emit = function (event: any, ...args: any[]) {
  const result = emit.call(this, event, ...args)
  if (event === RoomEvent.Disconnected) { clearInterval(intervals.get(this)); intervals.delete(this); void observe({ event: "disconnected" }) }
  if (event !== RoomEvent.Connected) return result
  const room = this
  void room.getSid().then(sid => observe({ event: "connected", sid }))
  intervals.set(room, setInterval(() => { void (async () => {
    let packets = 0
    for (const participant of room.remoteParticipants.values()) for (const publication of participant.audioTrackPublications.values()) {
      const stats = await publication.track?.getRTCStatsReport()
      stats?.forEach(stat => { if (stat.type === "inbound-rtp" && !stat.isRemote) packets += Number(stat.packetsReceived ?? 0) })
    }
    if (packets > 0) void observe({ event: "audio", packets })
  })().catch(() => undefined) }, 500))
  return result
}
let preparationStage = "bootstrap"
async function prepare() {
  const response = await fetch(base + "/__rtc-mobile/bootstrap", { headers })
  if (!response.ok) throw new Error("simulator fixture unavailable")
  const fixture = await response.json()
  preparationStage = "storage"
  if (!(await prepareProductStorage(() => true))) throw new Error("native storage preparation failed")
  const manager = openSDKManager()
  if (!manager) throw new Error("native SDK unavailable")
  const target = sdkServerTarget({ id: fixture.serverId, url: base })
  preparationStage = "accounts"
  const restored = (await manager.list()).some(account => account.userId === fixture.userId && account.serverId === target.serverId && account.serverUrl === target.serverUrl)
  await preferenceStrings.setItem("@magicchat/servers/v1", JSON.stringify({
    customServers: [{ id: fixture.serverId, url: base, name: "RTC native fixture", isBuiltIn: false }],
    recentServerId: fixture.serverId, selectedServerId: fixture.serverId,
  }))
  if (!restored) {
    preparationStage = "login"
    const session = await manager.login({ ...target, email: fixture.email, password: fixture.password })
    preparationStage = "remember"
    await rememberSession(preferenceStrings, manager, session)
  }
  preparationStage = "close"
  await manager.close()
  await observe({ event: "boot", restored })
}
function SimulatorApplicationTest() {
  const [ready, setReady] = useState(false)
  useEffect(() => { void prepare().then(() => setReady(true)).catch(error => { void observe({ event: "startup-error", stage: preparationStage, message: String(error) }) }) }, [])
  return ready ? <ExpoRoot context={routes} /> : <ActivityIndicator />
}
renderRootComponent(SimulatorApplicationTest)
