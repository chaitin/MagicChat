import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core"
import { Platform } from "react-native"

type PiPEvent = { scope: string; active: boolean; restore?: boolean; presentation?: "compact" | "fullScreen"; starting?: boolean }
type PiPModule = {
  setIOSPictureInPictureAsync?: (scope: string, start: boolean) => Promise<boolean>
  configurePictureInPictureAsync?: (scope: string, enabled: boolean, audio?: boolean) => Promise<boolean>
  enterPictureInPictureAsync?: (scope: string) => Promise<boolean>
  isPictureInPictureAsync?: () => Promise<boolean>
  isPictureInPictureSupportedAsync?: () => Promise<boolean>
  addListener: (name: string, listener: (event: PiPEvent) => void) => EventSubscription
}
const native = requireOptionalNativeModule<PiPModule>("MagicChatRTCSystem")
let iosSource: { scope: string; start: () => void; stop: () => void } | null = null
let iosStart: { scope: string; result: Promise<boolean> } | undefined
let androidStart: { scope: string; result: Promise<boolean> } | undefined

export function registerIOSPictureInPicture(scope: string, start: () => void, stop: () => void = () => {}) {
  const source = { scope, start, stop: () => {
    if (native?.setIOSPictureInPictureAsync) void native.setIOSPictureInPictureAsync(scope, false).catch(() => {})
    else stop()
  } }
  iosSource = source
  return () => { if (iosSource === source) { iosSource.stop(); iosSource = null } }
}

export async function enterSystemPictureInPicture(scope: string) {
  if (Platform.OS === "android") {
    if (androidStart?.scope === scope) return androidStart.result
    const start = { scope, result: native?.enterPictureInPictureAsync?.(scope).catch(() => false) ?? Promise.resolve(false) }
    androidStart = start
    try { return await start.result }
    finally { if (androidStart === start) androidStart = undefined }
  }
  const source = iosSource
  if (Platform.OS !== "ios" || source?.scope !== scope) return false
  if (!await native?.isPictureInPictureSupportedAsync?.() || source !== iosSource) return false
  if (native?.setIOSPictureInPictureAsync) {
    if (iosStart?.scope === scope) return iosStart.result
    // The native promise resolves on AVKit's didStart/failure callback. The
    // successful transition may already have replaced the inline source.
    const start = { scope, result: native.setIOSPictureInPictureAsync(scope, true)
      .then((started) => started && iosSource?.scope === scope).catch(() => false) }
    iosStart = start
    try { return await start.result }
    finally { if (iosStart === start) iosStart = undefined }
  } else source.start()
  return systemPictureInPictureActive(scope)
}

export function configureSystemPictureInPicture(scope: string, enabled: boolean, audio = false) {
  if (Platform.OS === "ios" && !enabled && iosSource?.scope === scope) iosSource.stop()
  return (Platform.OS === "android"
    ? native?.configurePictureInPictureAsync?.(scope, enabled, audio)
    : native?.configurePictureInPictureAsync?.(scope, enabled)) ?? Promise.resolve(false)
}
export function subscribeSystemPictureInPicture(scope: string, listener: (active: boolean, restore?: boolean, presentation?: "compact" | "fullScreen", starting?: boolean) => void) {
  if (!native?.configurePictureInPictureAsync) return () => {}
  const subscription = native.addListener("onPictureInPicture", (event) => {
    if (event.scope === scope) listener(event.active, event.restore, event.presentation, event.starting)
  })
  return () => subscription.remove()
}
export async function systemPictureInPictureActive(scope: string) {
  if (Platform.OS === "android" && androidStart?.scope === scope) return androidStart.result
  const source = iosSource
  if (Platform.OS === "ios" && source?.scope !== scope) return false
  if (Platform.OS === "ios" && iosStart?.scope === scope) return iosStart.result
  const active = await native?.isPictureInPictureAsync?.().catch(() => false) ?? false
  if (Platform.OS !== "ios") return active
  if (iosSource?.scope !== scope || active) return iosSource?.scope === scope && active
  // UIKit may background the scene before AVKit reports didStart. Turning off
  // the camera in that gap removes the track PiP is about to display.
  await new Promise<void>((resolve) => setTimeout(resolve, 800))
  const started = await native?.isPictureInPictureAsync?.().catch(() => false) ?? false
  return iosSource?.scope === scope && started
}
