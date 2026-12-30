import { useMemo } from "react";
import { useSessionScope } from "@/providers/sdk-workspace";
export function useIntegrationSession() {
  const scope = useSessionScope();
  const account = scope?.session?.account;
  return useMemo(() => {
    if (!account) throw Error("session_required");
    return Object.freeze({
      id: account.serverId,
      url: account.serverUrl,
      userId: account.userId,
    });
  }, [account]);
}
export function useIntegrationGeneration() {
  return useSessionScope()?.generation ?? 0;
}
