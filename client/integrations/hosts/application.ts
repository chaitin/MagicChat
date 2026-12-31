import type { IntegrationOperation } from './common/protocol.ts'

/** Only application-owned entry points may use the authenticated IM transport. */
export function applicationRequest(input: unknown) {
  const op = input as IntegrationOperation
  const allowed =
    op &&
    ((op.method === 'GET' && ['/info', '/documents/workspace', '/rtc/launch'].includes(op.path)) ||
      (op.method === 'POST' &&
        ['/auth/oidc-bootstrap', '/push/routes/resolve'].includes(op.path)) ||
      (op.method === 'PUT' && op.path === '/push/grants') ||
      (op.method === 'POST' && /^\/push\/grants\/[A-Za-z0-9_.:-]{1,256}\/revoke$/i.test(op.path)))
  if (
    !allowed ||
    op.path.split('/').some((part) => part === '.' || part === '..') ||
    (op.method === 'GET'
      ? op.body != null
      : !op.body || typeof op.body !== 'object' || Array.isArray(op.body))
  )
    throw Object.assign(Error('request_not_allowed'), { code: 'request_not_allowed' })
  return { method: op.method, path: op.path, ...(op.body != null ? { body: op.body } : {}) }
}
export function applicationResult(raw: string, original: boolean | undefined): unknown {
  const value = JSON.parse(raw, (_key, v) => {
    if (
      typeof v === 'number' &&
      (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
    )
      throw Error('unsafe_integer')
    return v
  })
  if (value?.success === false)
    throw Object.assign(Error('application_request_failed'), {
      code: value.error?.code ?? 'network',
    })
  if (original) return value
  if (value?.success !== true) throw Object.assign(Error('bad_response'), { code: 'bad_response' })
  return value.data
}
