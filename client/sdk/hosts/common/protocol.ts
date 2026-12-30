import type { Database } from './database.js'
import type { Files } from './files.js'

export interface Target {
  serverId: string
  serverUrl: string
  userId: string
}
export type Request = {
  raw?: boolean
  path: string
  method: string
  body?: unknown
  upload?: import('./files.js').Upload
  form?: FormData
}
/** 自定义宿主的开放帧边界，内置桥在收发处使用可辨识帧。 */
export type Frame = {
  t: string
  id?: number
  op?: string
  priority?: string
  args?: unknown
  name?: string
  data?: unknown
  value?: unknown
  error?: string
  execution?: 'not_started' | 'rejected' | 'unknown'
}
export interface Platform {
  device?: 'desktop' | 'android' | 'ios'
  serverUrl?: string
  integration?(request: IntegrationOperation, signal: AbortSignal): Promise<unknown>
  db: Database
  files?: Files
  request(request: Request, signal: AbortSignal): Promise<string>
  openSocket(receive: (frame: string) => void, disconnected: (code?: string) => void): () => void
  sendSocket?(frame: string): void | Promise<void>
  dispose?(): void
  clearSession?(): Promise<void>
}
export function normalizeTarget(input: Target): Target {
  const url = new URL(input.serverUrl)
  if (
    !/^https?:$/.test(url.protocol) ||
    (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    typeof input.serverId !== 'string' ||
    !input.serverId.trim() ||
    input.serverId.length > 256
  )
    throw new Error('无效的服务器地址或标识')
  return {
    serverId: input.serverId,
    serverUrl: url.href.replace(/\/+$/, ''),
    userId: input.userId.toLowerCase(),
  }
}
export async function accountKey(target: Target) {
  const raw = new TextEncoder().encode(
    JSON.stringify([target.serverId, target.serverUrl, target.userId]),
  )
  const bytes = await crypto.subtle.digest('SHA-256', raw)
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
}
export interface Core {
  memory: { readonly buffer: ArrayBuffer }
  reserve_input(n: number): number
  dispatch(): number
  output_len(): number
}

export class TransportError extends Error {}

export type IntegrationOperation = {
  action: 'chat' | 'external' | 'pkce'
  url?: string
  headers?: Record<string, string>
  form?: boolean
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  body?: Record<string, unknown> | null
  raw?: boolean
}
