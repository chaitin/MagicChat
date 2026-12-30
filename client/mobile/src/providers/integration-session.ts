import { useMemo } from "react";
import { useSessionScope } from "@/providers/sdk-workspace";
export function useIntegrationSession() {
  const scope = useSessionScope();
  const client = scope?.session?.client;
  const serverId = scope?.session?.account.serverId;
  const serverUrl = scope?.session?.account.serverUrl;
  const userId = scope?.session?.account.userId;
  return useMemo(() => {
    if (!client || serverId == null || serverUrl == null || userId == null)
      throw Error("session_required");
    return Object.freeze({ id: serverId, url: serverUrl, userId });
  }, [client, serverId, serverUrl, userId]);
}
export function useIntegrationGeneration() {
  return useSessionScope()?.generation ?? 0;
}
