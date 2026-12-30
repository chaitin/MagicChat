import { useMemo } from "react"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { useSessionScope } from "@/providers/sdk-workspace"
import { getSDKBridge } from "../../../modules/magicchat-sdk"
import { needsVerification } from "./accounts"

// Transport belongs to the immutable Client and login generation. Profile
// snapshots may change independently without replacing readers or integrations.
export function useApplicationAccess(session: SDKSession) {
  const scope = useSessionScope()
  const { client, account } = session
  const { serverId, serverUrl, userId } = account
  const generation = scope?.generation
  const isCurrent = scope?.isCurrent
  const applicationCycle = scope?.applicationCycle
  const transport = useMemo(() => {
    const bound = getSDKBridge()?.appReader({ serverId, serverUrl, userId })
    function currentCycle() {
      if (!isCurrent?.({ client }))
        throw Object.assign(Error("account_changed"), {
          code: "account_changed",
        })
      const cycle = applicationCycle?.()
      if (cycle == null || needsVerification(client)) throw Error("offline")
      return cycle
    }
    return {
      currentCycle,
      releaseFile: (uri: string) => getSDKBridge()?.releaseAppFile(uri) ?? Promise.resolve(),
      async read(operation: string, value: string | null, signal: AbortSignal) {
        const cycle = currentCycle()
        if (!bound) throw Error("unavailable")
        const result = await bound(operation, value, signal)
        try {
          if (signal.aborted) throw Error("cancelled")
          if (cycle !== currentCycle()) throw Error("offline")
        } catch (error) {
          if (operation === "documentDownload" || operation === "documentOriginal")
            await getSDKBridge()?.releaseAppFile(result)
          throw error
        }
        return result
      },
    }
  }, [client, serverId, serverUrl, userId, generation, isCurrent, applicationCycle])
  return useMemo(() => {
    const { id, name, nickname, avatar } = account.user
    return {
      ...transport,
      transport,
      generation,
      server: sdkAvatarServer(account),
      user: { id, name, nickname, avatar },
    }
  }, [transport, generation, account])
}
