import { AuthFailure, isRecord } from "../../shared/auth.ts"

export type ProjectRequest = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  path: string
  query?: [string, string][]
  body?: Record<string, unknown>
}
export type ProjectDispatch = (request: ProjectRequest) => Promise<Record<string, unknown>>

const page = ["cursor", "limit"]
const filters = [...page, "keyword", "status", "priority", "assignee_user_id", "label"]
const routes = new Map<string, string[]>([
  ["GET /projects", page],
  ["POST /projects", []],
  ["GET /projects/:id", []],
  ["GET /projects/:id/members", page],
  ["GET /projects/:id/tasks", filters],
  ["POST /projects/:id/tasks", []],
  ["GET /projects/:id/tasks/:id", []],
  ["PATCH /projects/:id/tasks/:id", []],
  ["DELETE /projects/:id/tasks/:id", []],
  ["GET /projects/:id/tasks/:id/activities", page],
  ["POST /projects/:id/tasks/:id/comments", []],
  ["GET /v2/sync/groups/:id/projects", []],
  ["PUT /conversations/:id/projects/:id", []],
  ["DELETE /conversations/:id/projects/:id", []],
])
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
function reject(): never {
  throw new AuthFailure("invalid_input", "项目请求格式不正确")
}

// 只接收 Main 业务组件生成的请求。先匹配完整路由，再逐项核准查询；不解析 URL 或路径转义。
export function projectRoute(input: unknown): ProjectRequest {
  if (
    !isRecord(input) ||
    Object.keys(input).some((k) => !["method", "path", "query", "body"].includes(k))
  )
    reject()
  const { method, path, query, body } = input
  if (
    typeof method !== "string" ||
    typeof path !== "string" ||
    path.length > 256 ||
    !/^\/[a-zA-Z0-9/-]+$/.test(path)
  )
    reject()
  const pattern = path
    .split("/")
    .map((part) => (id.test(part) ? ":id" : part))
    .join("/")
  const allowed = routes.get(method + " " + pattern)
  if (!allowed) reject()
  if (method === "GET" || method === "DELETE") {
    if (body !== undefined) reject()
  } else if (!isRecord(body)) reject()
  if (query !== undefined) {
    if (!allowed.length || !Array.isArray(query) || query.length > 110) reject()
    const seen = new Set<string>()
    let labels = 0
    for (const pair of query) {
      if (!Array.isArray(pair) || pair.length !== 2) reject()
      const [key, value] = pair
      if (!allowed.includes(key) || typeof value !== "string" || Buffer.byteLength(value) > 4096)
        reject()
      if (key === "label" ? ++labels > 100 : seen.has(key)) reject()
      if (key === "limit" && !/^(?:[1-9]\d?|100)$/.test(value)) reject()
      seen.add(key)
    }
    if (new URLSearchParams(query).toString().length + path.length + 1 > 16384) reject()
  }
  return { method, path, query, body } as ProjectRequest
}

function failure(code: string) {
  // 只处理已经派发的请求。回执损坏或丢失不能当作未写入，更不能在此重放。
  return Object.assign(Error(code), { code, outcome: "unknown" })
}
export function projectTransport(
  send: (request: ProjectRequest) => Promise<string>,
): ProjectDispatch {
  return async (request) => {
    const raw = await send(request)
    let result: unknown
    try {
      result = JSON.parse(raw, (_, value) => {
        if (
          typeof value === "number" &&
          (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
          throw failure("unsafe_integer")
        return value
      })
    } catch (error) {
      if ((error as { code?: string })?.code === "unsafe_integer") throw error
      throw failure("bad_response")
    }
    if (!isRecord(result)) throw failure("bad_response")
    if (result.success === false && isRecord(result.error)) {
      const code = result.error.code
      if (typeof code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(code)) throw failure(code)
    }
    if (result.success !== true || !isRecord(result.data)) throw failure("bad_response")
    return result.data
  }
}
