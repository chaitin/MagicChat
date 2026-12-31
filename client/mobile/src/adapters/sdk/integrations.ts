import { createIntegrations } from "../../../../integrations/typescript/integrations";
import {
  applicationRequest,
  applicationResult,
} from "../../../../integrations/hosts/application";
import { integrationNetwork } from "../../../../integrations/hosts/integration-network";
import { mobileIntegrationHost } from "../../../modules/integrations/host";
import { getSDKBridge } from "../../../modules/magicchat-sdk";
import type { SDKSession } from "./contracts";
import type { ApplicationAccess } from "./document-session";
export function createSessionIntegrations(
  target: Pick<SDKSession["account"], "serverId" | "serverUrl" | "userId">,
  app: ApplicationAccess,
) {
  return createIntegrations({
    ...target,
    host: mobileIntegrationHost(async (op, signal) => {
      if (op.action === "pkce") {
        const bridge = getSDKBridge();
        if (!bridge) throw Error("unavailable");
        return bridge.pkce();
      }
      if (op.action !== "chat") return integrationNetwork(op, signal);
      const request = applicationRequest(op);
      const raw = await app.read(
        "integrationRequest",
        JSON.stringify(request),
        signal,
      );
      return applicationResult(raw, op.raw);
    }),
  });
}
