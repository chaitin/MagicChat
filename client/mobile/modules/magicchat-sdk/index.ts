import { requireOptionalNativeModule } from "expo-modules-core"
import { createBridge, type SDKModule } from "./bridge"

export async function prepareProduct(confirmed:boolean) {
  const native = requireOptionalNativeModule<{prepareProduct?: (confirmed:boolean)=>Promise<string>}>("MagicChatSDK")
  return native?.prepareProduct?.(confirmed) ?? "blocked"
}

export function inspectLegacyInventory(official: string) {
  const native = requireOptionalNativeModule<{ inspectLegacy?: (official: string) => Promise<string> }>("MagicChatSDK")
  if (!native?.inspectLegacy) throw Error("preflight_unavailable")
  return native.inspectLegacy(official)
}

export function getSDKBridge() {
  const native = requireOptionalNativeModule<SDKModule>("MagicChatSDK")
  return native ? createBridge(native) : null
}

// 只传递默认网络是否可用；旧宿主只上报可用信号，不提供网络标识、地址或账号信息。
export function watchDefaultNetwork(update: (available: boolean) => void) {
  const native = requireOptionalNativeModule<{
    supportsNetworkRecovery?: boolean
    addListener(
      name: "onNetworkAvailable",
      listener: (event?: { available?: boolean }) => void,
    ): { remove(): void }
  }>("MagicChatSDK")
  const listener = native?.supportsNetworkRecovery
    ? native.addListener("onNetworkAvailable", (event) => update(event?.available !== false))
    : null
  return () => listener?.remove()
}
