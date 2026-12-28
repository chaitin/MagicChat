import type { Call, JsonObject, Options } from './common/types.js'

/** 仅限推送、屏蔽、举报和账号注销。path 相对于 /api/client，不接受查询参数。 */
export type BusinessRequest = { path: string } & (
  | { method: 'POST' | 'PUT'; body?: JsonObject; query?: never }
  | { method: 'GET' | 'DELETE'; body?: never; query?: never }
)

export function businessRequest(call: Call) {
  return <T = JsonObject>(input: BusinessRequest, options?: Options) =>
    call<T>('business.request', input, options)
}
