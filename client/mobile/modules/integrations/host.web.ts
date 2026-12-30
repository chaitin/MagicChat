import {
  integrationWorkerHost,
  type IntegrationTransport,
} from "../../../integrations/hosts/integrations";
export function mobileIntegrationHost(request: IntegrationTransport) {
  return integrationWorkerHost((receive, fail) => {
    const worker = new Worker("/integrations/hosts/integration-web-worker.js", {
      type: "module",
    });
    worker.onmessage = (event) => receive(event.data);
    worker.onerror = fail;
    worker.postMessage({ t: "init", value: "/integrations/integrations.wasm" });
    return worker;
  }, request);
}
