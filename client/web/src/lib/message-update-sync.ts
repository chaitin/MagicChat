import { replayMessageUpdates } from "../../../shared/message-update-replay"
import { ClientDataRequestError, createRequestError, readJson } from "./client-api/core"
import type { ClientDataErrorEnvelope, ClientDataSuccessEnvelope } from "./client-api/types"

export async function requestMessageUpdate(path: string, body?: Record<string, unknown>) {
  const response = await fetch(path, {
    credentials: "include",
    method: body ? "POST" : "GET",
    ...(body
      ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
      : {}),
  })
  const payload = await readJson<ClientDataErrorEnvelope | ClientDataSuccessEnvelope<unknown>>(
    response,
  )
  if (!response.ok || payload?.success === false)
    throw createRequestError(payload, response, "同步会议卡片失败")
  if (!payload || !("data" in payload)) throw new ClientDataRequestError("卡片更新响应格式不正确")
  return payload.data
}

export { replayMessageUpdates }
