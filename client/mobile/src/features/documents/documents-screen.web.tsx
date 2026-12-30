import { integrationErrorMessage } from "../../../../shared/integration-error";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { View, Linking } from "react-native";
import { Text } from "@/components/mi-sans-text";
import { DocumentLoadingState } from "./document-loading-state";
import { XGUIButton, useXGUITheme } from "@/xgui";
import {
  useIntegrationSession as useAuthenticatedSession,
  useIntegrationGeneration,
} from "@/providers/integration-session";
import { useIntegrations } from "@/providers/integration-provider";

// Document cards open this route synchronously in a new tab. Resolve the
// configured provider here and continue in that tab, preserving the chat page.
export function DocumentsScreen() {
  const { colors } = useXGUITheme();
  const sdk = useIntegrations();
  const target = useAuthenticatedSession();
  const generation = useIntegrationGeneration();
  const { integrationId, resourceId } = useLocalSearchParams<{
    integrationId?: string;
    resourceId?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([
    target.id,
    target.url,
    target.userId,
    generation,
    integrationId,
    resourceId,
    attempt,
  ]);
  const activeScope = useRef(scope);
  useLayoutEffect(() => {
    activeScope.current = scope;
  }, [scope]);
  const [resolved, setResolved] = useState<{
    scope: string;
    error: string;
    url: string;
  } | null>(null);
  const current = resolved?.scope === scope ? resolved : null;
  const error = current?.error ?? "";
  const url = current?.url ?? "";
  useEffect(() => {
    let cancelled = false;
    if (!sdk) return;
    void sdk
      .then((client) => client.documents.open({ integrationId, resourceId }))
      .then(({ url: destination }) => {
        if (cancelled || activeScope.current !== scope) return;
        setResolved({ scope, url: destination, error: "" });
        if (resourceId) window.location.replace(destination);
      })
      .catch((reason) => {
        if (!cancelled && activeScope.current === scope)
          setResolved({
            scope,
            url: "",
            error: integrationErrorMessage(reason, "打开文档失败"),
          });
      });
    return () => {
      cancelled = true;
    };
  }, [sdk, target, integrationId, resourceId, scope]);
  const mixedContent =
    typeof window !== "undefined" &&
    window.location.protocol === "https:" &&
    url.startsWith("http:");
  if (url && !resourceId && !error && !mixedContent)
    return (
      <View style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: 8, alignItems: "flex-end" }}>
          <XGUIButton size="mini" onPress={() => void Linking.openURL(url)}>
            独立窗口打开
          </XGUIButton>
        </View>
        <iframe
          title="文档工作台"
          src={url}
          style={{ flex: 1, width: "100%", height: "100%", border: 0 }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
        />
      </View>
    );
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.background0,
        padding: 24,
        gap: 12,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {!error && !mixedContent ? (
        <DocumentLoadingState />
      ) : (
        <Text
          accessibilityRole={error ? "alert" : "text"}
          style={{ color: colors.textSecondary, textAlign: "center" }}
        >
          {error || "此文档服务需在新窗口打开"}
        </Text>
      )}
      {error && (
        <XGUIButton onPress={() => setAttempt((value) => value + 1)}>
          重试
        </XGUIButton>
      )}
      {!!url && (
        <XGUIButton onPress={() => void Linking.openURL(url)}>
          打开文档
        </XGUIButton>
      )}
    </View>
  );
}
