import type { ReactNode } from "react"
import { useAppInfo } from "@/lib/app-info-context"
export function DocumentModuleGate({ children }: { children: ReactNode }) {
  const { documentsEnabled } = useAppInfo()
  if (!documentsEnabled)
    return (
      <div role="status" className="p-6 text-muted-foreground">
        文档服务未配置，请联系管理员。
      </div>
    )
  return children
}
