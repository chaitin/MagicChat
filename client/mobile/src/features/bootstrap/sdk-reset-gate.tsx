import * as SplashScreen from "expo-splash-screen"
import { useEffect, useRef, useState, type PropsWithChildren } from "react"
import { BackHandler, Pressable, ScrollView, useColorScheme } from "react-native"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import { prepareProductStorage } from "@/adapters/sdk/reset"
import { Text } from "@/components/mi-sans-text"
import { xguiColors } from "@/xgui/theme/colors"

type Phase = "checking" | "retrying" | "blocked" | "ready"

export function SDKResetGate({ children }: PropsWithChildren) {
  const colors = xguiColors[useColorScheme() === "dark" ? "dark" : "light"]
  const [phase, setPhase] = useState<Phase>("checking")
  const alive = useRef(false)
  const busy = useRef(false)
  function prepare() {
    if (!alive.current || busy.current) return
    busy.current = true
    return prepareProductStorage(() => alive.current)
      .catch(() => false)
      .then((ready) => {
        busy.current = false
        if (alive.current) setPhase(ready ? "ready" : "blocked")
      })
  }
  useEffect(() => {
    alive.current = true
    void prepare()
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (phase === "blocked") void SplashScreen.hideAsync().catch(() => {})
  }, [phase])
  if (phase === "ready") return <>{children}</>
  if (phase === "checking") return null
  const pending = phase === "retrying"
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background2 }}>
        <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
          <Text
            accessibilityRole="header"
            style={{ fontSize: 16, fontWeight: "600", color: colors.textPrimary }}
          >
            暂时无法完成升级
          </Text>
          <Text style={{ fontSize: 15, lineHeight: 24, color: colors.textSecondary }}>
            请检查应用版本和设备剩余存储空间后重试。
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={pending}
            onPress={() => {
              if (busy.current) return
              setPhase("retrying")
              void prepare()
            }}
            style={{
              borderRadius: 12,
              padding: 15,
              backgroundColor: colors.brand,
            }}
          >
            <Text style={{ fontSize: 16, textAlign: "center", color: colors.textOnColor }}>
              {pending ? "正在重试…" : "重试"}
            </Text>
          </Pressable>
          {!pending ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => BackHandler.exitApp()}
              style={{ padding: 12 }}
            >
              <Text style={{ textAlign: "center", fontSize: 15, color: colors.textPrimary }}>
                暂不继续，退出应用
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
