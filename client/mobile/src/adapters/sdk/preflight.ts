import { inspectLegacyInventory } from "../../../modules/magicchat-sdk"
import { startup } from "@/config/sdk-mode"
import { officialServer } from "@/config/server-config"
import { normalizeServerUrl } from "@/core/server-model"
import { preflightSummary } from "@/application/migration/preflight-summary"

export async function inspectOnRequest() {
  if (startup !== "preflight") throw Error("preflight_disabled")
  return preflightSummary(await inspectLegacyInventory(normalizeServerUrl(officialServer.url)))
}
