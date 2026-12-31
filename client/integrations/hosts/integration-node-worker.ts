import { parentPort, workerData } from 'node:worker_threads'
import { readFile } from 'node:fs/promises'
import { integrationEngine } from './integration-engine.ts'
const port = parentPort!
const engine = await integrationEngine(
  await readFile(
    String(workerData.wasm).startsWith('file:') ? new URL(workerData.wasm) : workerData.wasm,
  ),
  (frame) => port.postMessage(frame),
)
port.on('message', (frame) => engine.post(frame))
port.postMessage({ t: 'ready' })
