import { startup } from "@/config/sdk-mode"
import { SDKResetGate } from "@/features/bootstrap/sdk-reset-gate"
import { useEffect } from "react"
import { View } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"
import { startMobilePerfMonitoring } from "@/diagnostics/mobile-perf"
import { AppThemeProvider } from "@/providers/app-theme-provider"
import { ServerProvider } from "@/providers/server-provider"
import { SDKWorkspaceProvider } from "@/providers/sdk-workspace"
import { AppBlurTargetProvider } from "@/providers/app-blur-target"
import { XGUIToastProvider } from "@/xgui"
import { xguiColors } from "@/xgui/theme/colors"

// 未识别的宿主只显示禁用提示，不打开账号库。
const sdkEnabled =
  startup === "product" ||
  startup === "candidate" ||
  (startup === "sdk" && (__DEV__ || process.env.EXPO_PUBLIC_SDK_CANDIDATE === "1"))

export function AppProviders({
  children,
  preflight,
}: React.PropsWithChildren<{ preflight?: React.ReactNode }>) {
  // 预检期间不挂载普通路由、服务器偏好写回、账号自动恢复、推送或任一引擎。
  if (startup === "preflight") return preflight ?? null
  if (startup === "product" || startup === "candidate") {
    return (
      <SDKResetGate>
        <BusinessProviders>{children}</BusinessProviders>
      </SDKResetGate>
    )
  }
  return <BusinessProviders>{children}</BusinessProviders>
}

function BusinessProviders({ children }: React.PropsWithChildren) {
  useEffect(startMobilePerfMonitoring, [])

  return (
    <AppThemeProvider>
      {(scheme) => (
        <GestureHandlerRootView style={{ flex: 1 }}>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <XGUIToastProvider>
              <AppBlurTargetProvider>
                <View style={{ backgroundColor: xguiColors[scheme].background2, flex: 1 }}>
                  <ServerProvider>
                    <SDKWorkspaceProvider enabled={sdkEnabled}>{children}</SDKWorkspaceProvider>
                  </ServerProvider>
                </View>
              </AppBlurTargetProvider>
            </XGUIToastProvider>
          </SafeAreaProvider>
        </GestureHandlerRootView>
      )}
    </AppThemeProvider>
  )
}
