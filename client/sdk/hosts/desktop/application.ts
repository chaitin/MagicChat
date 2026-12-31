import { MessageChannel, type MessagePort, type Worker } from 'node:worker_threads'
import { isJsonInput } from '../../typescript/common/arguments.js'
import { SDKError } from '../../typescript/common/types.js'
import { TransportError, type Platform, type Request } from '../common/protocol.js'

/** 仅由可信宿主的操作映射生成；路径不含基址或查询串。 */
export type ApplicationRequest = {
  /** Only a trusted main-process mapper may opt into host-owned service routes. */
  scope?: 'host'
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: [string, string][]
  body?: Record<string, unknown>
}
export type ApplicationTransport = (
  input: ApplicationRequest,
  online: AbortSignal,
  lifetime: AbortSignal,
  signal?: AbortSignal,
) => Promise<string>

type Reply = { raw: string } | { error: string }

// 一个端口只等一次回执，关闭端口即取消等待。请求不占用 IM 的帧号、调度或离线队列。
export function applicationTransport(worker: Worker): ApplicationTransport {
  let pending = 0
  return async (input, online, lifetime, signal) => {
    if (!input || typeof input !== 'object' || !isJsonInput(input))
      throw new SDKError('invalid_arguments', 'not_started')
    if (pending >= 64) throw new SDKError('busy', 'not_started')
    const stop = signal ? AbortSignal.any([online, signal]) : online
    const reason = () => (lifetime.aborted ? 'closed' : online.aborted ? 'offline' : 'cancelled')
    if (stop.aborted) throw new SDKError(reason(), 'not_started')
    const { port1: port, port2 } = new MessageChannel()
    pending++
    try {
      return await new Promise<string>((resolve, reject) => {
        let done = false
        function abort() {
          finish({ error: reason() })
        }
        function finish(reply: Reply) {
          if (done) return
          done = true
          stop.removeEventListener('abort', abort)
          port.close()
          if ('error' in reply) reject(new SDKError(reply.error, 'unknown', false))
          else resolve(reply.raw)
        }
        port.once('message', finish)
        port.once('close', () => finish({ error: 'worker_failure' }))
        stop.addEventListener('abort', abort, { once: true })
        try {
          worker.postMessage({ t: 'application', port: port2, args: input }, [port2])
        } catch {
          port2.close()
          finish({ error: 'invalid_arguments' })
        }
      })
    } finally {
      pending--
    }
  }
}

// Worker 只拼接同源路径和编码后的参数，不接受认证操作、原始查询串、上传或自定义头。
function requestFor(input: ApplicationRequest): Request {
  const { path, method, query, body } = input
  if (
    Object.keys(input).some((k) => !['path', 'method', 'query', 'body', 'scope'].includes(k)) ||
    typeof path !== 'string' ||
    path.length > 512 ||
    path.split('/').some(part => part === '.' || part === '..') ||
    !/^(?:\/[a-zA-Z0-9_.:-]+)+$/.test(path) ||
    (input.scope !== undefined && input.scope !== 'host') ||
    (input.scope !== 'host' && /^\/(?:auth|me|api|apps|push|blocked-users|temporary-files)(?:\/|$)/i.test(path)) ||
    /\/(?:messages|reports)(?:\/|$)/i.test(path) ||
    !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
    (body !== undefined &&
      (method === 'GET' ||
        method === 'DELETE' ||
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body))) ||
    (query !== undefined &&
      (method !== 'GET' ||
        !Array.isArray(query) ||
        query.some(
          (pair) => !Array.isArray(pair) || pair.length !== 2 || pair.some((v) => typeof v !== 'string'),
        )))
  )
    throw new TransportError('request_not_allowed')
  const suffix = query?.length ? '?' + new URLSearchParams(query) : ''
  if (path.length + suffix.length > 16384) throw new TransportError('request_too_large')
  return { method, path: path + suffix, body }
}

export async function serveApplication(
  port: MessagePort,
  input: ApplicationRequest,
  request: Platform['request'],
  expire: (error: string) => void,
) {
  const controller = new AbortController()
  port.once('close', () => controller.abort())
  try {
    const raw = await request(requestFor(input), controller.signal)
    port.postMessage({ raw } satisfies Reply)
  } catch (error) {
    const code = error instanceof TransportError ? error.message : 'network'
    if (code === 'unauthorized' || code === 'account_mismatch') expire(code)
    port.postMessage({ error: code } satisfies Reply)
  } finally {
    port.close()
  }
}
