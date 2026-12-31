import {
  IntegrationProvider,
  useIntegrationModules,
} from "@/providers/integration-provider";
import { MobileRTCProvider } from "@/features/rtc/rtc-provider";
import {
  DocumentSurfaceHost,
  useRetainedDocumentSurface,
} from "@/features/documents/document-surface";
import { Redirect, Stack, usePathname, useRouter } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

import { useSessionScope } from "@/providers/sdk-workspace";
import { useXGUITheme } from "@/xgui";

function DocumentWarmup() {
  const router = useRouter();
  const enabled = useIntegrationModules()?.documentsEnabled === true;
  const retained = useRetainedDocumentSurface();
  // Android incognito WebViews clear the shared CookieManager when mounted.
  // A notification can cover an editor without unmounting its surface; the
  // pathname alone cannot tell whether its browser session is still in use.
  const busy = ["/office/documents", "/qr-webview"].includes(usePathname());
  useEffect(() => {
    if (Platform.OS === "web" || !enabled || busy || retained) return;
    // Preload the actual stack screen, not a second WebView: WKWebView's
    // non-persistent cookies belong to that instance alone.
    const idle = requestIdleCallback(() =>
      router.prefetch("/office/documents"),
    );
    return () => cancelIdleCallback(idle);
  }, [enabled, busy, retained, router]);
  return null;
}

export default function AppStackLayout() {
  const sdk = useSessionScope();
  const { colors } = useXGUITheme();
  if (!sdk?.session) return <Redirect href="/login" />;
  return (
    <IntegrationProvider>
      <MobileRTCProvider>
        <DocumentSurfaceHost>
          <DocumentWarmup />
          <Stack
            screenOptions={{
              contentStyle: { backgroundColor: colors.background0 },
              headerShown: false,
            }}
          >
            <Stack.Screen name="(drawer)" />
            <Stack.Screen name="create-group" />
            <Stack.Screen
              name="send-to"
              options={{ animation: "ios_from_right" }}
            />
            <Stack.Screen
              name="conversation/[conversationId]"
              options={{ animation: "ios_from_right" }}
            />
            <Stack.Screen
              name="chat-records/[recordId]"
              options={{ animation: "ios_from_right" }}
            />
            <Stack.Screen
              name="conversation/[conversationId]/report"
              options={{ gestureEnabled: false }}
            />
            <Stack.Screen name="conversation/[conversationId]/add-members" />
            <Stack.Screen name="conversation/[conversationId]/edit-group/[field]" />
            <Stack.Screen name="conversation/[parentConversationId]/topic/[conversationId]" />
            <Stack.Screen name="entity/[entityType]/[entityId]" />
            <Stack.Screen name="profile-nickname" />
            <Stack.Screen name="conversation/[conversationId]/details" />
            <Stack.Screen name="search" />
            <Stack.Screen
              name="account-deactivation"
              options={{ gestureEnabled: false }}
            />
            <Stack.Screen name="contacts/[category]" />
            <Stack.Screen name="office/projects" />
            <Stack.Screen name="office/meetings" />
            <Stack.Screen
              name="office/documents"
              options={{ animation: "none" }}
            />
            <Stack.Screen name="profile" />
            <Stack.Screen name="qr-scanner" />
            <Stack.Screen name="qr-result" />
            <Stack.Screen name="qr-webview" />
            <Stack.Screen name="storage" />
            <Stack.Screen name="debug" />
            <Stack.Screen name="debug/theme-colors" />
            <Stack.Screen name="debug/theme-colors/[scheme]" />
            <Stack.Screen name="debug/markdown-layout" />
            <Stack.Screen name="debug/xgui" />
            <Stack.Screen name="debug/xgui/[component]" />
          </Stack>
        </DocumentSurfaceHost>
      </MobileRTCProvider>
    </IntegrationProvider>
  );
}
