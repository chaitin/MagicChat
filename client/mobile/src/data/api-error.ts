export class ApiRequestError extends Error {
  code?: string
  kind?: "connection"
  status?: number

  constructor(message: string, options: { code?: string; kind?: "connection"; status?: number } = {}) {
    super(redactAuthorization(message))
    this.name = "ApiRequestError"
    this.code = options.code
    this.kind = options.kind
    this.status = options.status
  }
}

export function redactAuthorization(value: string) {
  return value
    .replace(/authorization\s*[:=]\s*(?:bearer\s+)?[^\s,;]+/gi, "Authorization: [REDACTED]")
    .replace(/bearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
}
