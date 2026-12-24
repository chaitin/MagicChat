import * as SplashScreen from "expo-splash-screen"
import { useEffect, useRef, useState, type PropsWithChildren } from "react"
import { Alert, BackHandler, Pressable, ScrollView, useColorScheme } from "react-native"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import { prepareProduct } from "@/adapters/sdk/reset"
import { Text } from "@/components/mi-sans-text"
import { xguiColors } from "@/xgui/theme/colors"

type Phase = "checking" | "consent" | "interrupted" | "resetting" | "blocked" | "ready"

export function SDKResetGate({ children }: PropsWithChildren) {
  const colors = xguiColors[useColorScheme() === "dark" ? "dark" : "light"]
  const [phase, setPhase] = useState<Phase>("checking")
  const alive = useRef(false)
  const busy = useRef(false)
  function prepare(confirmed: boolean) {
    if (!alive.current || busy.current) return
    busy.current = true
    return prepareProduct(confirmed)
      .then(
        (result) => {
          if (alive.current)
            setPhase(
              result === "ready" || result === "consent" || result === "interrupted" ? result : "blocked",
            )
        },
        () => {
          if (alive.current) setPhase("blocked")
        },
      )
      .finally(() => {
        busy.current = false
      })
  }
  useEffect(() => {
    alive.current = true
    void prepare(false)
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (phase !== "checking" && phase !== "ready") void SplashScreen.hideAsync().catch(() => {})
  }, [phase])
  if (phase === "ready") return <>{children}</>
  if (phase === "checking") return null
  const blocked = phase === "blocked"
  const pending = phase === "resetting"
  function ask() {
    if (blocked) {
      void prepare(false)
      return
    }
    if (phase !== "consent" && phase !== "interrupted") return
    Alert.alert(
      "确认清理旧版本机数据？",
      "清理涉及这台设备上所有旧版账号，不可撤销。过期附件、仅本地可见的历史和未发送内容可能永久丢失。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认清理并继续",
          style: "destructive",
          onPress: () => {
            if (!alive.current || busy.current) return
            setPhase("resetting")
            void prepare(true)
          },
        },
      ],
    )
  }
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background2 }}>
        <ScrollView contentContainerStyle={{ padding: 24, gap: 20 }}>
          <Text
            accessibilityRole="header"
            style={{ fontSize: 16, fontWeight: "600", color: colors.textPrimary }}
          >
            {blocked ? "暂时无法完成升级" : phase === "interrupted" ? "上次清理尚未完成" : "即应存储升级"}
          </Text>
          <Text style={{ fontSize: 15, lineHeight: 24, color: colors.textSecondary }}>
            {blocked
              ? "请检查版本及剩余存储空间后重试。为保护本机数据，应用不会自动跳过此步骤。请勿卸载或清除应用数据。"
              : "继续后将清除本机所有旧版账号的登录信息、离线消息和图片、视频等缓存，不迁移草稿和待发内容。仅存在本机的记录和过期附件可能无法恢复。"}
          </Text>
          <Text style={{ fontSize: 15, lineHeight: 24, color: colors.textSecondary }}>
            保留服务器配置、主题和新版账号数据。清理不会删除服务器数据，之后需重新登录，按权限同步仍可获取的内容。
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={pending}
            onPress={ask}
            style={{
              borderRadius: 12,
              padding: 15,
              backgroundColor: blocked ? colors.brand : colors.destructive,
            }}
          >
            <Text style={{ fontSize: 16, textAlign: "center", color: colors.textOnColor }}>
              {blocked ? "重新检查" : pending ? "正在清理…" : "清理旧数据并继续"}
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
