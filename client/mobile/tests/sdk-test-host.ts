import { createIntegrations } from "../../integrations/dist/typescript/integrations.js";
import { desktopIntegrationHost } from "../../integrations/dist/hosts/integration-desktop.js";
import {
  applicationRequest,
  applicationResult,
} from "../../integrations/dist/hosts/application.js";
import { integrationNetwork } from "../../integrations/dist/hosts/integration-network.js";
import type { AuthenticatedTarget } from "@/core/server-target";

// The native authenticated reader is the test boundary. No retired JS account
// vault or application login owner is installed alongside the SDK.
export function testIntegrations(
  target: AuthenticatedTarget,
  fetcher: typeof fetch = fetch,
  assertCurrent: () => void = () => {},
) {
  return createIntegrations({
    serverId: target.id,
    serverUrl: target.url,
    userId: target.userId,
    host: desktopIntegrationHost(async (op, signal) => {
      assertCurrent();
      if (op.action !== "chat") return integrationNetwork(op, signal);
      const request = applicationRequest(op);
      const response = await fetcher(
        target.url + "/api/client" + request.path,
        {
          method: request.method,
          signal,
          headers: {
            Authorization: "Bearer test-session-token",
            "Content-Type": "application/json",
          },
          body: request.body ? JSON.stringify(request.body) : undefined,
        },
      );
      assertCurrent();
      if (!response.ok)
        throw Object.assign(Error("request failed"), {
          code: response.status === 401 ? "unauthorized" : "network",
        });
      return applicationResult(await response.text(), op.raw);
    }),
  });
}
