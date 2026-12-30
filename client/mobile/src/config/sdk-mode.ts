import { applicationId } from "expo-application"
import { Platform } from "react-native"

export function chooseStartup(id: string | null, release: "preflight" | "product") {
  if (id === "cloud.baizhi.chat.sdkdebug") return "sdk"
  if (id === "cloud.baizhi.chat.sdkcandidate") return "candidate"
  if (id === "cloud.baizhi.chat") return release
  return "disabled"
}

export const startup = Platform.OS === "android" || Platform.OS === "ios"
  ? chooseStartup(applicationId, "product")
  : "disabled"
export const productSDK = startup === "product" || startup === "candidate"
