import type { Event } from './events.js'
export type { Event } from './events.js'

export type Priority = 'high' | 'normal' | 'low'
/** signal 取消等待，不回滚已发送的命令。 */
export type Options = { priority?: Priority; signal?: AbortSignal }
export type ProfileOptions = Options & { refresh?: boolean; full?: boolean }
export type JsonObject = Record<string, unknown>
export type Call = <T>(op: string, args?: JsonObject, options?: Options) => Promise<T>
export type Command = <T>(op: string, args: JsonObject, options?: Options) => Promise<T>
export type Subscribe = (handler: (event: Event) => void) => () => void
export type OnError = (reason: unknown) => void

export type ErrorCategory =
  | 'network'
  | 'auth'
  | 'permission'
  | 'storage'
  | 'validation'
  | 'cancelled'
  | 'internal'
  | 'unknown'
export interface SDKErrorInfo {
  code: string
  category: ErrorCategory
  retryable: boolean
}
export function errorInfo(code: string): SDKErrorInfo {
  let category: ErrorCategory = 'unknown'
  if (['network', 'offline', 'rate_limited', 'timeout'].includes(code)) category = 'network'
  else if (['unauthorized', 'account_changed', 'auth_expired'].includes(code)) category = 'auth'
  else if (['forbidden', 'conversation_unavailable', 'attachment_unavailable'].includes(code))
    category = 'permission'
  else if (code === 'storage') category = 'storage'
  else if (
    code.startsWith('invalid_') ||
    ['unsafe_integer', 'sticker_limit_reached', 'sticker_animation_too_large', 'request_too_large'].includes(
      code,
    )
  )
    category = 'validation'
  else if (code === 'cancelled') category = 'cancelled'
  else if (['busy', 'internal_error', 'worker_failure', 'bad_response'].includes(code))
    category = 'internal'
  return {
    code,
    category,
    retryable: category === 'network' || code === 'busy' || code === 'internal_error',
  }
}
export class SDKError extends Error implements SDKErrorInfo {
  readonly category: ErrorCategory
  readonly retryable: boolean
  constructor(
    public readonly code: string,
    public readonly outcome: 'not_started' | 'unknown' = 'unknown',
    allowRetry = true,
  ) {
    super(code)
    const info = errorInfo(code)
    this.category = info.category
    this.retryable = allowRetry && info.retryable
  }
}
