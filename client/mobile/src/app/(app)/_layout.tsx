import { Redirect, Stack } from "expo-router"

import { useSessionScope } from "@/providers/sdk-workspace"
import { useXGUITheme } from "@/xgui"

export default function AppStackLayout() {
  const sdk = useSessionScope()
  const { colors } = useXGUITheme()
  if (!sdk?.session) return <Redirect href="/login" />
  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.background0 },
        headerShown: false,
      }}
    >
      <Stack.Screen name="(drawer)" />
      <Stack.Screen name="create-group" />
      <Stack.Screen name="send-to" options={{ animation: "ios_from_right" }} />
      <Stack.Screen name="conversation/[conversationId]" options={{ animation: "ios_from_right" }} />
      <Stack.Screen name="chat-records/[recordId]" options={{ animation: "ios_from_right" }} />
      <Stack.Screen name="conversation/[conversationId]/report" options={{ gestureEnabled: false }} />
      <Stack.Screen name="conversation/[conversationId]/add-members" />
      <Stack.Screen name="conversation/[conversationId]/edit-group/[field]" />
      <Stack.Screen name="conversation/[parentConversationId]/topic/[conversationId]" />
      <Stack.Screen name="entity/[entityType]/[entityId]" />
      <Stack.Screen name="profile-nickname" />
      <Stack.Screen name="conversation/[conversationId]/details" />
      <Stack.Screen name="search" />
      <Stack.Screen name="account-deactivation" options={{ gestureEnabled: false }} />
      <Stack.Screen name="contacts/[category]" />
      <Stack.Screen name="office/projects" />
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
  )
}
