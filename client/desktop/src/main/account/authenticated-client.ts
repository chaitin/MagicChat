import { openAsBlob } from "node:fs"
import { type Session } from "electron"
import { AuthFailure, isRecord } from "../../shared/auth"
import { matchesFile } from "../message-files/file-identity"
import { AVATAR_ACCEPT, AVATAR_CONTENT_TYPES, detectAvatarContentType } from "./avatar-content-type"

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_AVATAR_BYTES = 5 * 1024 * 1024

export class AuthenticatedClient {
  constructor(
    private readonly serverUrl: string,
    private readonly serverSession: Session,
    private readonly token: string | ((previousToken?: string) => Promise<string>),
  ) {}

  private accessToken(previousToken?: string): Promise<string> {
    return typeof this.token === "string" ? Promise.resolve(this.token) : this.token(previousToken)
  }

  get(path: string): Promise<unknown> {
    return this.request(path, "GET")
  }

  post(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request(path, "POST", body)
  }

  put(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request(path, "PUT", body)
  }

  patch(path: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request(path, "PATCH", body)
  }

  delete(path: string): Promise<unknown> {
    return this.request(path, "DELETE")
  }

  async postFile(
    endpoint: string,
    fields: Record<string, string>,
    file: { name: string; fieldName?: string; contentType?: string } & (
      | { path: string; localFileIdentity?: string }
      | { bytes: ArrayBuffer }
    ),
  ): Promise<unknown> {
    this.assertEndpoint(endpoint)
    try {
      const formData = new FormData()
      for (const [name, value] of Object.entries(fields)) formData.set(name, value)
      formData.set(
        file.fieldName ?? "file",
        "path" in file
          ? await openAsBlob(
              file.path,
              file.contentType ? { type: file.contentType } : undefined,
            ).catch(() => {
              throw new AuthFailure("file_unavailable", "附件无法读取，请重新选择文件")
            })
          : new Blob([file.bytes], { type: file.contentType }),
        file.name,
      )
      const send = async (token: string) => {
        if (
          "path" in file &&
          file.localFileIdentity !== undefined &&
          !(await matchesFile(file.path, file.localFileIdentity))
        ) {
          throw new AuthFailure("file_unavailable", "录屏文件已变化，请重新选择")
        }
        return this.serverSession.fetch(`${this.serverUrl}${endpoint}`, {
          method: "POST",
          headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
          body: formData,
          credentials: "omit",
          signal: AbortSignal.timeout(10 * 60_000),
        })
      }
      const token = await this.accessToken()
      let response = await send(token)
      if (response.status === 401 && typeof this.token !== "string") {
        const replacement = await this.accessToken(token)
        if (replacement !== token) response = await send(replacement)
      }
      const payload = await readJson(response)
      if (!response.ok || (isRecord(payload) && payload.success === false)) {
        const error = isRecord(payload) && isRecord(payload.error) ? payload.error : undefined
        throw new AuthFailure(
          typeof error?.code === "string" ? error.code : `http_${response.status}`,
          typeof error?.message === "string" ? error.message : "发送文件失败",
        )
      }
      if (!isRecord(payload) || !("data" in payload)) {
        throw new AuthFailure("invalid_response", "发送文件响应格式不正确")
      }
      return payload.data
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      throw new AuthFailure(
        error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network",
        error instanceof Error && error.name === "TimeoutError" ? "发送文件超时" : "发送文件失败",
      )
    }
  }

  async downloadAvatar(sourceUrl: string): Promise<{ bytes: Uint8Array; contentType: string }> {
    let url: URL
    try {
      url = new URL(sourceUrl, `${this.serverUrl}/`)
    } catch {
      throw new AuthFailure("invalid_avatar_url", "头像地址格式不正确")
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new AuthFailure("invalid_avatar_url", "头像地址格式不正确")
    }
    const serverOrigin = new URL(this.serverUrl).origin
    try {
      const token = url.origin === serverOrigin ? await this.accessToken() : null
      const send = (value: string | null) =>
        this.serverSession.fetch(url.toString(), {
          method: "GET",
          headers: {
            Accept: AVATAR_ACCEPT,
            ...(value ? { Authorization: `Bearer ${value}` } : {}),
          },
          credentials: "omit",
          signal: AbortSignal.timeout(20_000),
        })
      let response = await send(token)
      if (response.status === 401 && token && typeof this.token !== "string") {
        const replacement = await this.accessToken(token)
        if (replacement !== token) response = await send(replacement)
      }
      if (!response.ok) throw new AuthFailure("avatar_download", "头像下载失败")
      if (response.url) {
        const finalUrl = new URL(response.url)
        if (finalUrl.protocol !== "https:" && finalUrl.protocol !== "http:") {
          throw new AuthFailure("avatar_download", "头像下载失败")
        }
      }
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? ""
      if (!AVATAR_CONTENT_TYPES.has(contentType)) {
        throw new AuthFailure("invalid_avatar", "头像文件格式不受支持")
      }
      const bytes = await readBytes(response, MAX_AVATAR_BYTES)
      const detectedContentType = detectAvatarContentType(bytes)
      if (!detectedContentType) {
        throw new AuthFailure("invalid_avatar", "头像文件内容不正确")
      }
      return { bytes, contentType: detectedContentType }
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      throw new AuthFailure("avatar_download", "头像下载失败")
    }
  }

  rtc(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    body: Record<string, unknown> | undefined,
    key: string | undefined,
    device: string,
    ringDevice?: string,
  ) {
    return this.request(`/api/client${path}`, method, body, {
      "X-RTC-Device-ID": device,
      "X-RTC-Protocol": "participant-v2",
      ...(ringDevice ? { "X-RTC-Ring-Device-ID": ringDevice } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    })
  }

  private async request(
    endpoint: string,
    method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
    body?: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown> {
    this.assertEndpoint(endpoint)
    try {
      const send = (token: string) =>
        this.serverSession.fetch(`${this.serverUrl}${endpoint}`, {
          method,
          headers: {
            Accept: "application/json",
            ...extraHeaders,
            Authorization: `Bearer ${token}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          credentials: "omit",
          signal: AbortSignal.timeout(20_000),
        })
      const token = await this.accessToken()
      let response = await send(token)
      if (response.status === 401 && typeof this.token !== "string") {
        const replacement = await this.accessToken(token)
        if (replacement !== token) response = await send(replacement)
      }
      const payload = await readJson(response)
      if (!response.ok || (isRecord(payload) && payload.success === false)) {
        const error = isRecord(payload) && isRecord(payload.error) ? payload.error : undefined
        throw new AuthFailure(
          typeof error?.code === "string" ? error.code : `http_${response.status}`,
          typeof error?.message === "string" ? error.message : "账号数据请求失败",
        )
      }
      if (!isRecord(payload) || !("data" in payload)) {
        throw new AuthFailure("invalid_response", "账号数据响应格式不正确")
      }
      return payload.data
    } catch (error) {
      if (error instanceof AuthFailure) throw error
      throw new AuthFailure(
        error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network",
        error instanceof Error && error.name === "TimeoutError"
          ? "账号数据请求超时"
          : "无法连接账号数据服务",
      )
    }
  }

  private assertEndpoint(endpoint: string) {
    if (!endpoint.startsWith("/api/client/") || endpoint.includes("\\")) {
      throw new AuthFailure("invalid_endpoint", "数据请求地址不受支持")
    }
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new AuthFailure("invalid_response", "账号数据响应为空")
  const bytes = await readBytes(response, MAX_RESPONSE_BYTES)
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new AuthFailure("invalid_response", "账号数据响应格式不正确")
  }
}

async function readBytes(response: Response, maximum: number): Promise<Uint8Array> {
  if (!response.body) throw new AuthFailure("invalid_response", "响应内容为空")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maximum) throw new AuthFailure("response_too_large", "响应内容过大")
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
