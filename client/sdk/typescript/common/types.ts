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
  else if (['unauthorized', 'account_changed', 'auth_expired', 'stale_account'].includes(code))
    category = 'auth'
  else if (['forbidden', 'conversation_unavailable', 'attachment_unavailable'].includes(code))
    category = 'permission'
  else if (code === 'storage') category = 'storage'
  else if (
    code.startsWith('invalid_') ||
    [
      'unsafe_integer',
      'sticker_limit_reached',
      'sticker_animation_too_large',
      'request_too_large',
    ].includes(code)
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
/** 仅用于调用失败。成功受理及服务端确认仍由各领域的结果和事件表达。 */
export type ErrorExecution = 'not_started' | 'rejected' | 'unknown'
export type ErrorRecovery =
  | 'none'
  | 'retry'
  | 'retry_with_same_key'
  | 'reconcile'
  | 'reauthenticate'

// 必须由调用点声明安全的重复方式。未识别的操作按不可重复的写入处理。
type Repeat = 'read' | 'same_key' | 'write'
function recoveryFor(
  code: string,
  execution: ErrorExecution,
  retryable: boolean,
  repeat: Repeat,
): ErrorRecovery {
  if (['unauthorized', 'account_mismatch', 'auth_expired'].includes(code)) return 'reauthenticate'
  if (repeat === 'same_key' && retryable) return 'retry_with_same_key'
  if (execution !== 'unknown') return retryable ? 'retry' : 'none'
  if (repeat === 'read') return retryable ? 'retry' : 'none'
  return 'reconcile'
}

export class SDKError extends Error implements SDKErrorInfo {
  readonly category: ErrorCategory
  readonly retryable: boolean
  readonly execution: ErrorExecution
  readonly recovery: ErrorRecovery
  readonly status?: number
  constructor(
    public readonly code: string,
    public readonly outcome: 'not_started' | 'unknown' = 'unknown',
    allowRetry = true,
    execution: ErrorExecution = outcome,
    repeat: Repeat = 'write',
  ) {
    const http = /^http:(\d{3}):([a-z_0-9]+)$/.exec(code)
    code = http?.[2] ?? code
    super(code)
    this.code = code
    this.status = http ? Number(http[1]) : undefined
    const info = errorInfo(code)
    this.category = info.category
    this.retryable = allowRetry && info.retryable
    this.execution = execution
    this.recovery = recoveryFor(code, execution, this.retryable, repeat)
  }
}
