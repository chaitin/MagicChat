import type { IntegrationOperation } from './common/protocol.ts'

/** Executes external I/O selected by Core, never includes the chat cookie or
 * follows redirects. Errors expose protocol codes rather than response text. */
export async function integrationNetwork(
  operation: IntegrationOperation,
  signal: AbortSignal,
): Promise<unknown> {
  if (operation.action === 'pkce') {
    const bytes = crypto.getRandomValues(new Uint8Array(48))
    const encode = (value: Uint8Array) =>
      btoa(String.fromCharCode(...value))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '')
    const verifier = encode(bytes)
    const challenge = encode(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
    )
    return { verifier, challenge }
  }
  if (operation.action !== 'external' || !operation.url) throw new Error('unsupported_host')
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 10000)
  try {
    const response = await fetch(operation.url, {
      method: operation.method,
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        ...operation.headers,
        'Content-Type': operation.form ? 'application/x-www-form-urlencoded' : 'application/json',
      },
      body:
        operation.body == null
          ? undefined
          : operation.form
            ? new URLSearchParams(operation.body as Record<string, string>).toString()
            : JSON.stringify(operation.body),
    })
    const value = await response.json()
    if (!response.ok)
      throw Object.assign(new Error('会议请求失败'), {
        status: response.status,
        code:
          response.status === 401
            ? 'meeting_unauthorized'
            : typeof value.error === 'string'
              ? value.error
              : 'network',
      })
    return value
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

export function integrationError(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    error.name === 'StaleAccountOperationError'
  )
    return 'stale_account'
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'network'
  const status =
    error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
      ? error.status
      : undefined
  return status && status >= 400 && status <= 599 && /^[a-z_0-9]+$/.test(code)
    ? `http:${status}:${code}`
    : code
}
