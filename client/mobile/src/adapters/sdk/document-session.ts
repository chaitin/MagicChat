import type { AuthenticatedTarget } from "@/core/server-target";
import type { SDKSession } from "@/adapters/sdk/contracts";
import { getSDKBridge } from "../../../modules/magicchat-sdk";
let current: SDKSession | null = null;
export function bindDocumentSession(session: SDKSession) {
  current = session;
  return () => {
    if (current === session) current = null;
  };
}
export function documentSession(target: AuthenticatedTarget) {
  const session = current;
  if (
    !session ||
    session.account.serverId !== target.id ||
    session.account.serverUrl !== target.url ||
    session.account.userId !== target.userId
  )
    throw Error("account_changed");
  const { account } = session;
  const reader = getSDKBridge()?.appReader(account);
  const isCurrent = () => current === session;
  const check = () => {
    if (!isCurrent()) throw Error("account_changed");
  };
  return {
    isCurrent,
    check,
    async read<T>(id: string): Promise<T> {
      check();
      if (!reader) throw Error("native_upgrade_required");
      const envelope = JSON.parse(
        await reader("documentMetadata", id, new AbortController().signal),
      );
      check();
      if (envelope.success !== true || !envelope.data)
        throw Error("document_unavailable");
      return envelope.data as T;
    },
    async download(id: string, original: boolean) {
      check();
      if (!reader) throw Error("native_upgrade_required");
      const data = await reader(
        original ? "documentOriginal" : "documentDownload",
        id,
        new AbortController().signal,
      );
      check();
      return data;
    },
  };
}
