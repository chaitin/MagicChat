import { integrationNetwork, integrationError } from './integration-network.js'
import { runSQL } from './common/database.js'
import type { IOFrame, ClientOutput } from './common/frames.js'
import { fileRuntime } from './common/files.js'
import { TransportError, type Core, type Platform, type Frame } from './common/protocol.js'
export * from './common/protocol.js'
export type { Files } from './common/files.js'
export type { Database, Row, Bind } from './common/database.js'

// 此处只实现字节传递、I/O 和资源释放；合并、校准及重试决策均在内核。
export async function runEngine(
  bytes: BufferSource | Core,
  platform: Platform,
  send: (frame: Frame) => void,
) {
  const core =
    'dispatch' in bytes
      ? bytes
      : ((await WebAssembly.instantiate(bytes, {})).instance.exports as unknown as Core)
  const enc = new TextEncoder(),
    dec = new TextDecoder()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const controller = new AbortController()
  const transfers = fileRuntime(platform.files, input, platform.serverUrl)
  let closed = false,
    socketEpoch = 0,
    disconnect: (() => void) | undefined
  function closeSocket() {
    socketEpoch++
    disconnect?.()
    disconnect = undefined
  }
  function close() {
    if (closed) return
    closed = true
    closeSocket()
    controller.abort()
    transfers.close()
    for (const t of timers) clearTimeout(t)
    try {
      platform.db.close()
    } finally {
      platform.dispose?.()
    }
  }
  async function io({ op, args }: IOFrame) {
    switch (op) {
      case 'integration':
        if (platform.integration) return platform.integration(args, controller.signal)
        if (args.action !== 'chat') return integrationNetwork(args, controller.signal)
        const result = JSON.parse(
          await platform.request(
            {
              path: args.path,
              method: args.method,
              body: args.body,
              raw: args.raw,
            },
            controller.signal,
          ),
        )
        if (!result.success) throw new TransportError(result.error?.code ?? 'network')
        return result.data
      case 'forget_session':
        await platform.clearSession?.()
        return null
      case 'files':
        return transfers.execute(args)
      case 'init': {
        const version = platform.db.rows('PRAGMA user_version', [])[0].user_version
        if (typeof version === 'number' && version >= 0 && version < 7 && args.version === 7) {
          platform.db.exec('BEGIN IMMEDIATE')
          try {
            if (version === 0) platform.db.exec(args.schema)
            if (version < 2) platform.db.exec(args.attachments)
            if (version < 3) platform.db.exec(args.contacts)
            if (version < 4) platform.db.exec(args.p0)
            if (version < 5) platform.db.exec(args.avatars)
            if (version < 6) platform.db.exec(args.stickers)
            platform.db.exec(args.stickerVariants)
            platform.db.exec('COMMIT')
          } catch (err) {
            platform.db.exec('ROLLBACK')
            throw err
          }
        } else if (version !== args.version) throw new Error('schema_version')
        return { files: !!platform.files, device: platform.device }
      }
      case 'db':
        return runSQL(platform.db, args.statements, args.write)
      case 'uuid':
        return crypto.randomUUID()
      case 'http': {
        if (!args.upload) return platform.request(args, controller.signal)
        if (!platform.files) throw new TransportError('unsupported_host')
        const { key, name, contentType, sizeBytes, fields, field } = args.upload
        const file = await platform.files.staged(key, contentType).catch(() => {
          throw new TransportError('upload_missing')
        })
        if (file.size !== sizeBytes) throw new TransportError('size_mismatch')
        const form = new FormData()
        for (const [k, v] of Object.entries(fields)) form.append(k, v)
        form.append(field, file, name)
        queueMicrotask(() => transfers.progress(key, 'upload', 0, sizeBytes))
        const result = await platform.request({ ...args, form }, controller.signal)
        transfers.progress(key, 'upload', sizeBytes, sizeBytes)
        return result
      }
      case 'delay':
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            timers.delete(timer)
            resolve()
          }, args)
          timers.add(timer)
        })
      case 'connect': {
        closeSocket()
        const generation = socketEpoch
        const deliver = (frame: Frame) =>
          queueMicrotask(() => {
            if (generation === socketEpoch) input(frame)
          })
        disconnect = platform.openSocket(
          (raw) => deliver({ t: 'socket', value: raw }),
          (error) => deliver({ t: 'disconnect', error }),
        )
        return null
      }
      case 'socket_send':
        if (!disconnect || !platform.sendSocket) throw new TransportError('realtime_unavailable')
        await platform.sendSocket(args)
        return null
      case 'disconnect':
        closeSocket()
        return null
      default:
        throw new Error('unknown_host_request')
    }
  }
  function input(frame: Frame) {
    if (closed) return
    let bytes: Uint8Array
    try {
      bytes = enc.encode(JSON.stringify({ ...frame, now: Date.now() }))
    } catch {
      // 自定义宿主也可以直接投递命令。编码错误发生在进入 WASM 之前，实例仍然可用。
      if (frame.t === 'call')
        send({ t: 'reply', id: frame.id, error: 'invalid_arguments', execution: 'not_started' })
      else {
        send({ t: 'fatal', error: 'core_failure' })
        close()
      }
      return
    }
    try {
      const addr = core.reserve_input(bytes.length)
      new Uint8Array(core.memory.buffer, addr, bytes.length).set(bytes)
      const output = core.dispatch()
      const frames: (IOFrame | ClientOutput)[] = JSON.parse(
        dec.decode(new Uint8Array(core.memory.buffer, output, core.output_len())),
      )
      for (const packet of frames) {
        if (packet.t !== 'io' || packet.op === 'meeting_media') {
          send(packet)
          continue
        }
        void io(packet).then(
          (value) => input({ t: 'done', id: packet.id, value }),
          (err) =>
            input({
              t: 'done',
              id: packet.id,
              error:
                packet.op === 'integration'
                  ? integrationError(err)
                  : packet.op === 'http' || packet.op === 'files'
                    ? err instanceof TransportError
                      ? err.message
                      : packet.op === 'files'
                        ? 'storage'
                        : 'network'
                    : packet.op === 'db' || packet.op === 'init'
                      ? 'storage'
                      : 'host',
            }),
        )
      }
    } catch {
      send({ t: 'fatal', error: 'core_failure' })
      close()
    }
  }
  return { input, close }
}
