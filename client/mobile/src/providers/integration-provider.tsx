import { createSessionIntegrations } from "@/adapters/sdk/integrations";
import {
  createDocumentAccess,
  type DocumentAccess,
} from "@/adapters/sdk/document-session";
import { useApplicationAccess } from "@/application/session/use-application-access";
import type { SDKSession } from "@/adapters/sdk/contracts";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import { useSessionScope } from "@/providers/sdk-workspace";
import type {
  IntegrationClient,
  ModuleSnapshot,
} from "@/adapters/sdk/contracts";
const Modules = createContext<ModuleSnapshot | null>(null);
const Context = createContext<Promise<IntegrationClient> | null>(null);
const Documents = createContext<DocumentAccess | null>(null);
export function useDocumentAccess() {
  const access = useContext(Documents);
  if (!access) throw Error("session_required");
  return access;
}
export function IntegrationProvider({ children }: { children: ReactNode }) {
  const scope = useSessionScope();
  if (!scope?.session) return <>{children}</>;
  return (
    <BoundIntegrationProvider
      session={scope.session}
      generation={scope.generation}
    >
      {children}
    </BoundIntegrationProvider>
  );
}
function BoundIntegrationProvider({
  session,
  generation,
  children,
}: {
  session: SDKSession;
  generation: number;
  children: ReactNode;
}) {
  const { client } = session;
  const { key, serverId, serverUrl, userId } = session.account;
  const target = useMemo(
    () => Object.freeze({ serverId, serverUrl, userId }),
    [serverId, serverUrl, userId],
  );
  const scope = useMemo(
    () => ({ client, key, target, generation }),
    [client, key, target, generation],
  );
  const { transport: app } = useApplicationAccess(session);
  const documents = useMemo(
    () =>
      createDocumentAccess(
        {
          id: scope.target.serverId,
          url: scope.target.serverUrl,
          userId: scope.target.userId,
        },
        app,
      ),
    [scope, app],
  );
  const [modules, setModules] = useState<{
    scope: typeof scope;
    snapshot: ModuleSnapshot;
  } | null>(null);
  const [entry, setEntry] = useState<{
    scope: typeof scope;
    client: Promise<IntegrationClient>;
  } | null>(null);
  useEffect(() => {
    let closed = false;
    let stop: (() => void) | undefined;
    const client = createSessionIntegrations(scope.target, app);
    setEntry({ scope, client });
    const stopEvents = scope.client.subscribe((event) => {
      if (
        (event.name === "application.event" &&
          event.data.event.startsWith("rtc.")) ||
        (event.name === "connection.changed" && event.data === "ready")
      )
        void client.then((sdk) => sdk.meetings.invalidate()).catch(() => {});
    });
    void client
      .then(async (sdk) => {
        if (closed) {
          return;
        }
        stop = sdk.subscribe((event) => {
          if (!closed && event.name === "integrations.changed")
            setModules({ scope, snapshot: event.data });
        });
        await sdk.modules.watch();
      })
      .catch(() => {});
    const subscription = AppState.addEventListener("change", (state) => {
      void client
        .then((sdk) => sdk.modules.setForeground(state === "active"))
        .catch(() => {});
    });
    return () => {
      closed = true;
      stop?.();
      subscription.remove();
      stopEvents();
      void client.then((sdk) => sdk.close()).catch(() => {});
    };
  }, [scope, app]);
  return (
    <Documents.Provider value={documents}>
      <Modules.Provider
        value={modules?.scope === scope ? modules.snapshot : null}
      >
        <Context.Provider value={entry?.scope === scope ? entry.client : null}>
          {children}
        </Context.Provider>
      </Modules.Provider>
    </Documents.Provider>
  );
}
export function useIntegrations() {
  return useContext(Context);
}

export function useIntegrationModules() {
  return useContext(Modules);
}
