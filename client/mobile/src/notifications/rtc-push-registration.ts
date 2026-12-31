import { requireOptionalNativeModule } from "expo-modules-core"
import { Platform } from "react-native"
import type { PushInstallation } from "./push-types"
import { updatePushVoIPToken } from "./push-gateway-api"

type VoIPModule = {
  clearGrantAsync?(grant: string): Promise<void>
  getVoIPTokenAsync(): Promise<string>
  addListener(name: "onVoIPToken", handler: () => void): { remove(): void }
}
const native = requireOptionalNativeModule<VoIPModule>("MagicChatRTCSystem")

export async function synchronizeVoIPRegistration(
  installation: PushInstallation,
) {
  if (Platform.OS !== "ios" || !native?.getVoIPTokenAsync) return
  const token = await native.getVoIPTokenAsync()
  await updatePushVoIPToken(
    installation.installationId,
    installation.managementToken,
    token,
  )
}

export function onVoIPTokenChanged(handler: () => void) {
  return Platform.OS === "ios"
    ? native?.addListener("onVoIPToken", handler)
    : undefined
}

export async function clearNativeRTCGrant(grant: string) {
  await native?.clearGrantAsync?.(grant).catch(() => undefined)
}
