import { useMemo } from "react"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { useSessionScope } from "@/providers/sdk-workspace"
import { getSDKBridge } from "../../../modules/magicchat-sdk"
import { needsVerification } from "./accounts"

// 业务页不持有聊天客户端，也不自行登录。原生端将操作名绑定到固定的只读接口。
export function useApplicationAccess(session: SDKSession) {
  const scope = useSessionScope()
  return useMemo(() => {
    const bound = getSDKBridge()?.appReader(session.account)
    function currentCycle() {
      if (!scope?.isCurrent(session)) throw Object.assign(Error("account_changed"), { code: "account_changed" })
      const cycle = scope.applicationCycle?.()
      if (cycle == null || needsVerification(session.client)) throw Error("offline")
      return cycle
    }
    const { id, name, nickname, avatar } = session.account.user
    return {
      generation: scope?.generation,
      server: sdkAvatarServer(session.account),
      user: { id, name, nickname, avatar },
      async read(operation: string, value: string | null, signal: AbortSignal) {
        const cycle = currentCycle()
        if (!bound) throw Error("unavailable")
        const result = await bound(operation, value, signal)
        if (cycle !== currentCycle()) throw Error("offline")
        return result
      },
    }
  }, [scope, session])
}
