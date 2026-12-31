export interface Target {
  serverId: string
  serverUrl: string
  userId: string
}
export type Frame = {
  t: string
  id?: number
  op?: string
  args?: unknown
  name?: string
  data?: unknown
  value?: unknown
  error?: string
  cleanup?: boolean
}
export interface Core {
  memory: { readonly buffer: ArrayBuffer }
  reserve_input(n: number): number
  dispatch(): number
  output_len(): number
}
export type IntegrationOperation = {
  action: 'chat' | 'external' | 'pkce' | 'browser'
  url?: string
  headers?: Record<string, string>
  form?: boolean
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  body?: Record<string, unknown> | null
  raw?: boolean
}
