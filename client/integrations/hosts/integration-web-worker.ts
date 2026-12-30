import { integrationEngine } from './integration-engine.ts'
import type { Frame } from './common/protocol.ts'
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Frame>) => void) | null
  postMessage(frame: Frame): void
}
let engine: Awaited<ReturnType<typeof integrationEngine>>
scope.onmessage = (event) => {
  if (event.data.t !== 'init') return
  void (async () => {
    const response = await fetch(event.data.value as string)
    if (!response.ok) throw new Error('missing_core')
    engine = await integrationEngine(await response.arrayBuffer(), (frame) =>
      scope.postMessage(frame),
    )
    scope.onmessage = (input) => engine.post(input.data)
    scope.postMessage({ t: 'ready' })
  })().catch(() => scope.postMessage({ t: 'fatal', error: 'worker_failure' }))
}
