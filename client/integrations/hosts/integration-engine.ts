import type { Core, Frame } from './common/protocol.ts'

/** Minimal I/O pump for adoption by an existing authenticated host. Core
 * requests are forwarded unchanged; only the host timer is executed here. */
export async function integrationEngine(bytes: BufferSource, send: (frame: Frame) => void) {
  const core = (await WebAssembly.instantiate(bytes, {})).instance.exports as unknown as Core
  const encoder = new TextEncoder(),
    decoder = new TextDecoder()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let closed = false
  const post = (frame: Frame) => {
    if (closed) return
    try {
      const bytes = encoder.encode(JSON.stringify({ ...frame, now: Date.now() }))
      const ptr = core.reserve_input(bytes.length)
      new Uint8Array(core.memory.buffer, ptr, bytes.length).set(bytes)
      const result = core.dispatch()
      const output: Frame[] = JSON.parse(
        decoder.decode(new Uint8Array(core.memory.buffer, result, core.output_len())),
      )
      for (const packet of output) {
        if (packet.t === 'io' && packet.op === 'uuid') {
          queueMicrotask(() => post({ t: 'done', id: packet.id, value: crypto.randomUUID() }))
        } else if (packet.t === 'io' && packet.op === 'delay') {
          const timer = setTimeout(() => {
            timers.delete(timer)
            post({ t: 'done', id: packet.id, value: null })
          }, packet.args as number)
          timers.add(timer)
        } else send(packet)
      }
    } catch {
      send({ t: 'fatal', error: 'core_failure' })
      close()
    }
  }
  const close = () => {
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
  }
  return { post, close }
}
