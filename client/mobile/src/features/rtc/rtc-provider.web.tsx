import PhoneData from "@hugeicons/core-free-icons/dist/esm/PhoneIcon";
import VideoData from "@hugeicons/core-free-icons/dist/esm/Video01Icon";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert, Pressable, View } from "react-native";
import { Text } from "@/components/mi-sans-text";
import { Phone, ChevronRight } from "@/components/icons/integration-icons";
import { useLocalSearchParams } from "expo-router";
import {
  useIntegrationSession as useAuthenticatedSession,
  useIntegrationGeneration,
} from "@/providers/integration-session";
import { useIntegrations } from "@/providers/integration-provider";
import { MeetingWebFrame } from "./meeting-web-frame";
import { MeetingPresenceSource } from "./meeting-presence-source.web";
import { CompactIconButton } from "@/components/buttons/compact-icon-button";
import { XGUIButton, useXGUITheme } from "@/xgui";

type Launch = { url: string; enabled: boolean };
const Context = createContext<{
  scope: string;
  enabled: boolean;
  ongoing: { id: string; media_mode: "audio" | "video" } | null;
  open: (path?: string, params?: Record<string, string>) => void;
} | null>(null);

// Browsers use the meeting site's normal OIDC flow. Native authorization codes
// and device-bound bearer sessions are never requested from this host.
export function MobileRTCProvider({ children }: { children: ReactNode }) {
  const session = useAuthenticatedSession();
  const generation = useIntegrationGeneration();
  const scope = JSON.stringify([
    session.id,
    session.url,
    session.userId,
    generation,
  ]);
  const sdk = useIntegrations();
  const [page, setPage] = useState<{
    id: number;
    scope: string;
    url: string;
    active: boolean;
    closing?: boolean;
    next?: { id: number; url: string };
  } | null>(null);
  const [state, setState] = useState<{ scope: string; launch: Launch } | null>(
    null,
  );
  const launch = state?.scope === scope ? state.launch : null;
  const sequence = useRef(0);
  // A replacement service or disable/re-enable cycle needs a fresh report.
  const presenceScope = useMemo(
    () => ({ sdk, scope, url: launch?.url, enabled: launch?.enabled }),
    [sdk, scope, launch?.url, launch?.enabled],
  );
  const [presence, setPresence] = useState<{
    source: typeof presenceScope;
    id: string;
    media_mode: "audio" | "video";
  } | null>(null);
  useEffect(() => {
    if (!sdk) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void sdk
      .then((client) => {
        if (disposed) return;
        stop = client.subscribe((event) => {
          if (event.name === "integrations.changed") {
            const launch = event.data.meetings;
            setState({ scope, launch: launch ?? { enabled: false, url: "" } });
          }
        });
        return client.modules.get().then((value) => {
          if (!disposed)
            setState({
              scope,
              launch: value.meetings ?? { enabled: false, url: "" },
            });
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [sdk, scope]);
  const open = useCallback(
    (path = "/", params?: Record<string, string>) => {
      if (!launch?.enabled) return;
      if (!sdk) return;
      void sdk
        .then((client) => client.meetings.open({ path, params }))
        .then(({ url }) => {
          const id = ++sequence.current;
          setPage((current) => {
            if (current?.scope === scope && current.closing)
              return { ...current, next: { id, url } };
            return current?.scope === scope &&
              (current.active || current.url === url)
              ? current
              : { id, scope, url, active: false };
          });
        })
        .catch((error) =>
          Alert.alert("打开会议失败", (error as Error).message),
        );
    },
    [sdk, launch, scope],
  );
  return (
    <Context.Provider
      value={{
        scope,
        enabled: launch?.enabled === true,
        open,
        ongoing:
          launch?.enabled &&
          presence?.source === presenceScope &&
          !(page?.scope === scope && page.active)
            ? presence
            : null,
      }}
    >
      {children}
      {launch?.enabled && (
        <MeetingPresenceSource
          key={JSON.stringify([scope, launch.url])}
          origin={launch.url}
          account={session.userId}
          onChange={(meeting) =>
            setPresence(meeting ? { source: presenceScope, ...meeting } : null)
          }
        />
      )}
      {page?.scope === scope && (
        <MeetingWebFrame
          key={page.id}
          url={page.url}
          onClose={() =>
            setPage((current) =>
              current?.id === page.id
                ? current.next
                  ? { ...current.next, scope, active: false }
                  : null
                : current,
            )
          }
          onClosing={(closing) =>
            setPage((current) =>
              current?.id === page.id && current.closing !== closing
                ? { ...current, closing }
                : current,
            )
          }
          onActivity={(active) =>
            setPage((current) =>
              current?.scope === scope && current.url === page.url
                ? { ...current, active }
                : current,
            )
          }
        />
      )}
    </Context.Provider>
  );
}

export function RTCActiveMeetingBanner() {
  const runtime = useContext(Context);
  const { colors } = useXGUITheme();
  if (!runtime?.enabled || !runtime.ongoing) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="会议进行中，查看或接管"
      onPress={() =>
        runtime.open("/meetings/" + encodeURIComponent(runtime.ongoing!.id))
      }
      style={{
        marginHorizontal: 8,
        marginBottom: 8,
        minHeight: 44,
        padding: 12,
        borderRadius: 8,
        backgroundColor: colors.background1,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
      }}
    >
      <Phone size={18} color={colors.link} />
      <Text style={{ flex: 1, color: colors.textPrimary, fontSize: 14 }}>
        会议进行中
      </Text>
      <Text style={{ color: colors.link, fontSize: 12 }}>查看或接管</Text>
      <ChevronRight size={16} color={colors.link} />
    </Pressable>
  );
}

export function useRTCConversationActions(
  conversation: { id: string; type: string } | undefined,
) {
  const launch = useContext(Context);
  return useMemo(() => {
    if (!launch?.enabled || !conversation || conversation.type !== "direct")
      return [];
    return [
      {
        icon: PhoneData,
        label: "语音通话",
        onPress: () =>
          launch.open("/", {
            conversation_id: conversation.id,
            media_mode: "audio",
          }),
      },
    ];
  }, [conversation, launch]);
}

export function RTCConversationButtons({
  conversation,
}: {
  conversation: { id: string; type: string };
}) {
  const actions = useRTCConversationActions(conversation);
  if (!actions.length) return null;
  return (
    <View style={{ flexDirection: "row" }}>
      {actions.map((action) => (
        <CompactIconButton
          key={action.label}
          icon={action.icon}
          accessibilityLabel={action.label}
          onPress={action.onPress}
        />
      ))}
    </View>
  );
}

export function useRTCRecordAction(sessionId: string) {
  const launch = useContext(Context);
  return launch?.enabled
    ? () => launch.open("/meetings/" + encodeURIComponent(sessionId))
    : undefined;
}
export function RTCRecordButton({ sessionId }: { sessionId: string }) {
  const launch = useContext(Context);
  return launch?.enabled ? (
    <XGUIButton
      variant="secondary"
      size="mini"
      onPress={() => launch.open("/meetings/" + encodeURIComponent(sessionId))}
    >
      查看通话
    </XGUIButton>
  ) : null;
}

export function MobileRTCSettings() {
  const launch = useContext(Context);
  return launch?.enabled ? (
    <XGUIButton
      size="mini"
      variant="secondary"
      onPress={() => launch.open("/", { settings: "1" })}
    >
      来电设置
    </XGUIButton>
  ) : null;
}

export function useRTCModuleActions() {
  const launch = useContext(Context);
  return launch?.enabled
    ? {
        openMeetings: (mode?: "audio" | "video") =>
          launch.open("/", mode ? { media_mode: mode } : undefined),
        openSettings: () => launch.open("/", { settings: "1" }),
      }
    : null;
}

export function RTCNotificationRoute() {
  const launch = useContext(Context);
  const consumed = useRef<string | null>(null);
  const params = useLocalSearchParams<{ rtcSessionId?: string }>();
  const id = typeof params.rtcSessionId === "string" ? params.rtcSessionId : "";
  useEffect(() => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) {
      consumed.current = null;
      return;
    }
    if (!launch?.enabled) return;
    const key = JSON.stringify([launch.scope, id]);
    if (consumed.current !== key) {
      consumed.current = key;
      launch.open("/meetings/" + encodeURIComponent(id));
    }
  }, [launch, id]);
  return null;
}
