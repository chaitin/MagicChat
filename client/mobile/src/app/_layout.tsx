import { Stack, useGlobalSearchParams, usePathname, useRouter } from "expo-router"
import { useFonts } from "expo-font"
import * as SplashScreen from "expo-splash-screen"
import { useEffect, useRef, useState } from "react"
import { useAccountControls, useSessionScope } from "@/providers/sdk-workspace"

import { initializeInputEmojiFallback } from "@/native/android-emoji-font-fallback"
import { AppProviders } from "@/providers/app-providers"
import { MigrationPreflight } from "@/features/bootstrap/migration-preflight"

void SplashScreen.preventAutoHideAsync().catch(() => undefined)
SplashScreen.setOptions({ duration: 150 })

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    JiyingEmoji: require("../../assets/fonts/emoji/JiyingEmoji.ttf"),
    JetBrainsMono: require("../../assets/fonts/jetbrains-mono/JetBrainsMono-Regular.ttf"),
    "JetBrainsMono-SemiBold": require("../../assets/fonts/jetbrains-mono/JetBrainsMono-SemiBold.ttf"),
    "JetBrainsMono-Italic": require("../../assets/fonts/jetbrains-mono/JetBrainsMono-Italic.ttf"),
    "JetBrainsMono-SemiBoldItalic": require("../../assets/fonts/jetbrains-mono/JetBrainsMono-SemiBoldItalic.ttf"),
  })
  const [inputFontsInitialized, setInputFontsInitialized] = useState(false)
  useEffect(() => {
    if (!fontsLoaded && !fontError) return
    let active = true
    void initializeInputEmojiFallback().finally(() => {
      if (active) setInputFontsInitialized(true)
    })
    return () => {
      active = false
    }
  }, [fontError, fontsLoaded])
  const fontsReady = (fontsLoaded || Boolean(fontError)) && inputFontsInitialized
  return (
    <AppProviders preflight={<MigrationPreflight />}>
      <RootRoutes fontsReady={fontsReady} />
    </AppProviders>
  )
}

function RootRoutes({ fontsReady }: { fontsReady: boolean }) {
  const sdk = useSessionScope()
  const busy = useAccountControls()?.busy
  if (!sdk || !fontsReady) return null
  return (
    <>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="login" options={{ gestureEnabled: !busy }} />
        <Stack.Screen name="account-management" options={{ gestureEnabled: !busy }} />
        <Stack.Screen name="server-management" />
        <Stack.Screen name="server-editor" />
        <Stack.Protected guard={!!sdk.session}>
          <Stack.Screen name="(app)" />
          <Stack.Screen
            name="image-preview"
            options={{ animation: "fade", presentation: "fullScreenModal" }}
          />
          <Stack.Screen
            name="video-preview"
            options={{ animation: "fade", presentation: "fullScreenModal" }}
          />
        </Stack.Protected>
      </Stack>
      <SDKStartup signedIn={!!sdk.session} generation={sdk.generation} />
    </>
  )
}

function SDKStartup({ signedIn, generation }: { signedIn: boolean; generation: number }) {
  const router = useRouter()
  const pathname = usePathname()
  const { mode } = useGlobalSearchParams<{ mode?: string }>()
  const handled = useRef(0)
  useEffect(() => {
    if (generation === handled.current) return
    handled.current = generation
    // Expo 的外层容器只认识内部根节点，应用页面必须通过 Router 的路径切换。
    // 首页和普通登录页已有声明式重定向；不要再次替换刚刚挂载的消息列表。
    if (pathname === "/" || (signedIn && pathname === "/login" && mode !== "add-account")) return
    if (router.canDismiss()) router.dismissAll()
    router.replace(signedIn ? "/messages" : "/login")
  }, [generation, mode, pathname, router, signedIn])
  useEffect(() => {
    if (pathname !== "/") void SplashScreen.hideAsync().catch(() => undefined)
  }, [pathname])
  return null
}
