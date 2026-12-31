import { adminFetch } from "@/lib/auth"

export type ModuleSettings = {
  document_service_url: string
  meeting_public_url: string
}

export async function requestModuleSettings(
  value?: ModuleSettings
): Promise<ModuleSettings> {
  const response = await adminFetch("/api/admin/settings/modules", {
    method: value ? "PUT" : "GET",
    credentials: "include",
    ...(value
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }
      : {}),
  })
  const payload = await response.json().catch(() => undefined)
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message ?? "功能模块配置请求失败")
  }
  if (
    typeof payload.data?.document_service_url !== "string" ||
    typeof payload.data?.meeting_public_url !== "string"
  ) {
    throw new Error("功能模块配置响应格式错误")
  }
  return payload.data
}
