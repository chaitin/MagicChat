import type { Call, JsonObject, Options } from './common/types.js'

/** 受控的业务 JSON 请求。path 相对于 /api/client，筛选条件使用 query 单独传入。 */
export type BusinessRequest = { path: string } & (
  | {
      method: 'GET'
      query?: {
        limit?: number | string
        cursor?: string
        label?: string | readonly string[]
        [filter: string]: string | number | readonly string[] | undefined
      }
      body?: never
    }
  | { method: 'POST' | 'PUT' | 'PATCH'; body?: JsonObject; query?: never }
  | { method: 'DELETE'; body?: never; query?: never }
)

export function businessRequest(call: Call) {
  return <T = JsonObject>(input: BusinessRequest, options?: Options) =>
    call<T>('business.request', input, options)
}
