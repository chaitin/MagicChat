import { Worker } from 'node:worker_threads'
import { integrationWorkerHost, type IntegrationTransport } from './integrations.ts'
import type { Frame } from './common/protocol.ts'
export function desktopIntegrationHost(request: IntegrationTransport, assets?: URL) {
  return integrationWorkerHost((receive, fail) => {
    const worker = new Worker(
      assets
        ? new URL('hosts/integration-node-worker.js', assets)
        : new URL('./integration-node-worker.js', import.meta.url),
      {
        workerData: {
          wasm: (assets
            ? new URL('integrations.wasm', assets)
            : new URL('../integrations.wasm', import.meta.url)
          ).href,
        },
        execArgv: [],
      },
    )
    worker.on('message', (frame: Frame) => receive(frame))
    worker.on('error', fail)
    worker.on('exit', fail)
    return worker
  }, request)
}
