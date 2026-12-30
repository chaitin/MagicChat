import { bindDocumentSession } from "@/adapters/sdk/document-session";
import {
  createContext,
  useContext,
  useEffect,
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
export function IntegrationProvider({ children }: { children: ReactNode }) {
  const sessionScope = useSessionScope();
  const session = sessionScope?.session;
  const scope = JSON.stringify([
    session?.account.key,
    sessionScope?.generation,
  ]);
  useEffect(
    () => (session ? bindDocumentSession(session) : undefined),
    [session],
  );
  const [modules, setModules] = useState<{
    scope: string;
    snapshot: ModuleSnapshot;
  } | null>(null);
  const [entry, setEntry] = useState<{
    scope: string;
    client: Promise<IntegrationClient>;
  } | null>(null);
  useEffect(() => {
    let closed = false;
    let stop: (() => void) | undefined;
    if (!session) return;
    const client = Promise.resolve({
      ...session.client,
      close: async () => {},
    });
    setEntry({ scope, client });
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
    };
  }, [scope, session]);
  return (
    <Modules.Provider
      value={modules?.scope === scope ? modules.snapshot : null}
    >
      <Context.Provider value={entry?.scope === scope ? entry.client : null}>
        {children}
      </Context.Provider>
    </Modules.Provider>
  );
}
export function useIntegrations() {
  return useContext(Context);
}

export function useIntegrationModules() {
  return useContext(Modules);
}
