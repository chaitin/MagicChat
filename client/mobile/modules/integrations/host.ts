import { requireNativeModule } from "expo-modules-core";
import {
  integrationWorkerHost,
  type IntegrationTransport,
} from "../../../integrations/hosts/integrations";
import type { Frame } from "../../../integrations/hosts/common/protocol";
let sequence = 0;
export function mobileIntegrationHost(request: IntegrationTransport) {
  const native = requireNativeModule("MagicChatIntegrations");
  return integrationWorkerHost((receive, fail) => {
    const scope = String(++sequence);
    let closed = false;
    const subscription = native.addListener(
      "onFrame",
      (event: { scope: string; frame: string }) => {
        if (!closed && event.scope === scope) {
          try {
            receive(JSON.parse(event.frame) as Frame);
          } catch {
            fail();
          }
        }
      },
    );
    const opened = native.openAsync(scope);
    void opened.then(() => {
      if (!closed) receive({ t: "ready" });
    }, fail);
    return {
      postMessage: (frame: unknown) => {
        if (!closed)
          void native.postAsync(scope, JSON.stringify(frame)).catch(fail);
      },
      async terminate() {
        closed = true;
        subscription.remove();
        await opened.catch(() => {});
        await native.closeAsync(scope);
      },
    };
  }, request);
}
