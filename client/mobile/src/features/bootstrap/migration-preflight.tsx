import { useEffect, useRef, useState } from "react"
import { Pressable, ScrollView, useColorScheme } from "react-native"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import * as SplashScreen from "expo-splash-screen"
import { inspectOnRequest } from "@/adapters/sdk/preflight"
import { Text } from "@/components/mi-sans-text"
import { xguiColors } from "@/xgui/theme/colors"

// 不依赖主题偏好、认证或业务 Provider。进入页面本身不读取数据。
export function MigrationPreflight() {
  const colors = xguiColors[useColorScheme() === "dark" ? "dark" : "light"]
  const [report, setReport] = useState("")
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {})
  }, [])
  async function inspect() {
    if (running.current) return
    running.current = true
    setBusy(true)
    setReport("")
    try {
      setReport(await inspectOnRequest())
    } catch {
      setReport("当前构建未提供安全的只读检查能力，未启动迁移。")
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background2 }}>
        <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
          <Text style={{ color: colors.textPrimary, fontSize: 16, fontWeight: "600" }}>迁移前检查</Text>
          <Text style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 23 }}>
            仅在本机统计账号、聊天记录和附件。不登录、不联网、不清理数据，也不会发送消息或同步已读。
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={inspect}
            style={{ backgroundColor: colors.brand, borderRadius: 12, padding: 15 }}
          >
            <Text style={{ color: colors.textOnColor, textAlign: "center", fontSize: 16 }}>
              {busy ? "正在检查…" : report ? "重新检查" : "开始只读检查"}
            </Text>
          </Pressable>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.textPrimary, fontSize: 15, lineHeight: 23 }}
          >
            {report}
          </Text>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
