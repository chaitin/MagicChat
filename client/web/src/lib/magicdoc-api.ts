import { ClientDataRequestError } from "@/lib/client-data-api"

export async function magicDocRequest<T>(
  documentId: string,
  path: string,
  signal: AbortSignal,
  body?: unknown,
  key?: string
): Promise<T> {
  const response = await fetch(
    `/api/client/documents/${encodeURIComponent(documentId)}/${path}`,
    {
      credentials: "include",
      signal,
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }
  )
  const payload = (await response.json()) as {
    success?: boolean
    data?: T
    error?: { code?: string; message?: string }
  }
  if (!response.ok || !payload.success || !payload.data) {
    throw new ClientDataRequestError(
      payload.error?.message || "文档服务暂时不可用",
      { status: response.status, code: payload.error?.code }
    )
  }
  return payload.data
}
