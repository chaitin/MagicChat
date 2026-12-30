import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { type ReactNode } from "react"
import { Image, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { PageHeader } from "@/components/navigation/page-header"
import { useXGUITheme } from "@/xgui"

export function LoginView({ appInfo, busy, onBack, children }: {
  appInfo?: { appName: string; organizationName: string }
  busy: boolean
  onBack: () => void
  children: ReactNode
}) {
  const { colors } = useXGUITheme()
  return (
    <View style={[styles.screen, { backgroundColor: colors.background0 }]}>
      <PageHeader
        backDisabled={busy}
        backIcon={ArrowLeft01Icon}
        backIconColor={colors.textPrimary}
        background={colors.background0}
        compactIconButtons
        onBackPress={onBack}
        title=""
      />
      <KeyboardAwareScreen
        contentBackground={colors.background0}
        contentStyle={{ alignItems: "center", paddingBottom: 128, paddingHorizontal: 18, paddingTop: 7 }}
        edges={["left", "right", "bottom"]}
        keyboardShouldPersistTaps="always"
      >
      <View style={styles.content}>
        <View style={styles.body}>
          <View style={styles.brand}>
            <Image
              accessibilityLabel="即应 Logo"
              source={require("../../../assets/images/icon.png")}
              style={styles.logo}
            />
            {appInfo ? (
              <View style={styles.brandText}>
                <Text style={[styles.appName, { color: colors.textPrimary }]}>
                  {appInfo.appName} 智能协作平台
                </Text>
                <Text style={[styles.organization, { color: colors.brand5 }]}>
                  {appInfo.organizationName} 的工作空间
                </Text>
              </View>
            ) : null}
          </View>

          {children}
        </View>
      </View>
      </KeyboardAwareScreen>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, maxWidth: 440, width: "100%" },
  body: { flexGrow: 1, gap: 48, justifyContent: "center" },
  brand: { alignItems: "center", flexDirection: "row", gap: 13, justifyContent: "center" },
  logo: { borderRadius: 10, height: 52, width: 52 },
  brandText: { flexShrink: 1, gap: 4 },
  appName: { fontSize: 16, fontWeight: "600", lineHeight: 27 },
  organization: { fontSize: 14, lineHeight: 21 },
})
