import { useEffect, useRef, useState, type ReactNode } from "react"
import type { ServerTarget } from "@/core/server-target"
// eslint-disable-next-line import/no-unresolved
import IconDatabase from "@tabler/icons-react-native/IconDatabase"
// eslint-disable-next-line import/no-unresolved
import IconDeviceDesktop from "@tabler/icons-react-native/IconDeviceDesktop"
// eslint-disable-next-line import/no-unresolved
import IconHelpCircle from "@tabler/icons-react-native/IconHelpCircle"
// eslint-disable-next-line import/no-unresolved
import IconInfoCircle from "@tabler/icons-react-native/IconInfoCircle"
// eslint-disable-next-line import/no-unresolved
import IconLogout from "@tabler/icons-react-native/IconLogout"
// eslint-disable-next-line import/no-unresolved
import IconMoon from "@tabler/icons-react-native/IconMoon"
// eslint-disable-next-line import/no-unresolved
import IconPalette from "@tabler/icons-react-native/IconPalette"
// eslint-disable-next-line import/no-unresolved
import IconRefresh from "@tabler/icons-react-native/IconRefresh"
// eslint-disable-next-line import/no-unresolved
import IconSwitchHorizontal from "@tabler/icons-react-native/IconSwitchHorizontal"
// eslint-disable-next-line import/no-unresolved
import IconChevronRight from "@tabler/icons-react-native/IconChevronRight"
// eslint-disable-next-line import/no-unresolved
import IconSun from "@tabler/icons-react-native/IconSun"
import { useRouter, type Href } from "expo-router"
import { Alert, Linking, Pressable, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { AppAvatar } from "@/components/avatar/app-avatar"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { appConfig } from "@/config/app-config"
import type { ThemePreference } from "@/config/theme-preference"
import { AppUpdateDialog } from "@/features/updates/app-update-dialog"
import { useAppUpdate } from "@/features/updates/use-app-update"
import { useAppTheme } from "@/providers/app-theme-provider"
import { XGUIActionSheet, XGUIList, XGUIListItem, XGUIPicker, useXGUITheme, useXGUIToast, type XGUIPickerItem } from "@/xgui"

const THEME_OPTIONS = [
  { icon: ({ color, size, strokeWidth }) => <IconDeviceDesktop color={color} size={size} strokeWidth={strokeWidth} />, label: "跟随系统", value: "system" },
  { icon: ({ color, size, strokeWidth }) => <IconSun color={color} size={size} strokeWidth={strokeWidth} />, label: "浅色主题", value: "light" },
  { icon: ({ color, size, strokeWidth }) => <IconMoon color={color} size={size} strokeWidth={strokeWidth} />, label: "深色主题", value: "dark" },
] satisfies readonly XGUIPickerItem<ThemePreference>[]

const THEME_LABELS: Record<ThemePreference, string> = {
  dark: "深色主题",
  light: "浅色主题",
  system: "跟随系统",
}

export function SettingsView({ session, currentUserName, avatar, userId, organizationName, isSigningOut, handleLogout, handlesLogoutConfirmation = false, preferenceItem, children, checkOnly = false }: {
  userId?: string
  session: ServerTarget
  currentUserName: string
  avatar?: string
  organizationName: string
  isSigningOut: boolean
  handleLogout: () => Promise<unknown>
  handlesLogoutConfirmation?: boolean
  preferenceItem?: ReactNode
  children?: ReactNode
  checkOnly?: boolean
}) {
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const router = useRouter()
  const appUpdate = useAppUpdate()
  const updateConfirmedRef = useRef(false)
  const themeSwitchFrameRef = useRef<number | null>(null)
  const { preference: themePreference, setPreference: setThemePreference } = useAppTheme()
  const [themePickerOpen, setThemePickerOpen] = useState(false)
  const [logoutSheetOpen, setLogoutSheetOpen] = useState(false)
  const [pendingTheme, setPendingTheme] = useState<ThemePreference>(themePreference)

  function openThemePicker() {
    setPendingTheme(themePreference)
    setThemePickerOpen(true)
  }

  function handleThemeConfirm(value: ThemePreference) {
    if (value === themePreference) return
    toast.show({ duration: 0, message: "正在切换主题", type: "loading" })
    themeSwitchFrameRef.current = requestAnimationFrame(() => {
      setThemePreference(value)
      themeSwitchFrameRef.current = requestAnimationFrame(() => {
        themeSwitchFrameRef.current = null
        toast.hide()
      })
    })
  }
  useEffect(() => () => {
    if (themeSwitchFrameRef.current !== null) {
      cancelAnimationFrame(themeSwitchFrameRef.current)
      themeSwitchFrameRef.current = null
      toast.hide()
    }
  }, [toast])

  function confirmLogout() {
    if (isSigningOut) return
    if (handlesLogoutConfirmation) void handleLogout()
    else setLogoutSheetOpen(true)
  }

  function openAboutWebsite() {
    void Linking.openURL(appConfig.websiteUrl).catch(() => {
      Alert.alert("无法打开即应官网", "请稍后重试。")
    })
  }

  function openHelpCenter() {
    void Linking.openURL(appConfig.helpCenterUrl).catch(() => {
      Alert.alert("无法打开帮助中心", "请稍后重试。")
    })
  }

  async function handleCheckForUpdates() {
    toast.show({ duration: 0, message: "正在检查更新", type: "loading" })
    try {
      const release = await appUpdate.checkForUpdates()
      toast.hide()
      if (!release) toast.show({ message: "已经是最新版本", modal: false, type: "success" })
    } catch (error: unknown) {
      toast.show({
        message: error instanceof Error ? error.message : "检查更新失败",
        modal: false,
        type: "error",
      })
    }
  }

  function startAvailableUpdate() {
    if (checkOnly) return appUpdate.cancelUpdate()
    if (appUpdate.platform === "ios") {
      appUpdate.cancelUpdate()
      toast.show({ message: "iOS 暂不支持应用内安装，请联系管理员更新", modal: false, type: "text" })
      return
    }
    void appUpdate.startUpdate()
  }

  return (
    <>
      <KeyboardAwareScreen
        contentBackground={colors.background0}
        edges={[]}
        elastic
      >
        <View style={{ alignSelf: "center", maxWidth: 440, paddingBottom: 18, paddingTop: 7, width: "100%" }}>
          <View style={{ backgroundColor: colors.background0, overflow: "hidden" }}>
            <Pressable
              accessibilityLabel="个人信息"
              accessibilityRole="button"
              onPress={() => router.push("/profile" as Href)}
              style={({ pressed }) => ({
                backgroundColor: pressed
                  ? colors.background1
                  : colors.background2,
              })}
            >
              <View style={{ alignItems: "center", flexDirection: "row", gap: 18, minHeight: 116, paddingHorizontal: 18, paddingVertical: 18 }}>
                <AppAvatar accessibilityLabel={currentUserName} avatar={avatar} entityId={userId} server={session} size="$7" type="user" />
                <View style={{ flex: 1, gap: 7, justifyContent: "center" }}>
                  <Text numberOfLines={1} style={{ color: colors.textPrimary, fontSize: 16, fontWeight: "600", lineHeight: 27 }}>
                    {currentUserName}
                  </Text>
                  <Text numberOfLines={1} style={{ color: colors.textSecondary, fontSize: 14, lineHeight: 21 }}>
                    {organizationName}
                  </Text>
                </View>
                <IconChevronRight
                  color={colors.textPlaceholder}
                  size={18}
                  strokeWidth={1}
                />
              </View>
            </Pressable>
          </View>

          <View>
            <XGUIList size="large">
              <XGUIListItem
                icon={({ size, strokeWidth }) => <IconPalette color={colors.yellow} size={size} strokeWidth={strokeWidth} />}
                onPress={openThemePicker}
                title="外观主题"
                value={THEME_LABELS[themePreference]}
              />
              <XGUIListItem
                icon={({ size, strokeWidth }) => <IconDatabase color={colors.blue} size={size} strokeWidth={strokeWidth} />}
                onPress={() => router.push("/storage" as Href)}
                separator
                title="存储空间"
              />
              {preferenceItem}
            </XGUIList>

            <XGUIList size="large">
              <XGUIListItem
                icon={({ size, strokeWidth }) => <IconInfoCircle color={colors.brand} size={size} strokeWidth={strokeWidth} />}
                onPress={openAboutWebsite}
                title="关于即应"
              />
              <XGUIListItem
                separator
                icon={({ size, strokeWidth }) => <IconHelpCircle color={colors.brand} size={size} strokeWidth={strokeWidth} />}
                onPress={openHelpCenter}
                title="帮助与反馈"
              />
              <XGUIListItem
                disabled={appUpdate.status !== "idle"}
                separator
                icon={({ size, strokeWidth }) => <IconRefresh color={colors.brand} size={size} strokeWidth={strokeWidth} />}
                onPress={
                  appUpdate.status === "idle"
                    ? () => void handleCheckForUpdates()
                    : undefined
                }
                title="检查更新"
                value={appUpdate.installedVersion.label}
              />
            </XGUIList>

            <XGUIList size="large">
              <XGUIListItem
                centerContent
                destructive
                icon={({ color, size, strokeWidth }) => <IconSwitchHorizontal color={color} size={size} strokeWidth={strokeWidth} />}
                onPress={() => router.push("/account-management" as Href)}
                title="切换账号"
              />
            </XGUIList>

            <XGUIList size="large">
              <XGUIListItem
                centerContent
                destructive
                icon={({ color, size, strokeWidth }) => <IconLogout color={color} size={size} strokeWidth={strokeWidth} />}
                onPress={confirmLogout}
                title="退出登录"
              />
            </XGUIList>
            {children}
          </View>
        </View>
      </KeyboardAwareScreen>

      <XGUIPicker
        columns={[THEME_OPTIONS]}
        onChange={([value]) => {
          if (value) setPendingTheme(value)
        }}
        onConfirm={([value]) => {
          if (value) handleThemeConfirm(value)
        }}
        onOpenChange={setThemePickerOpen}
        open={themePickerOpen}
        title="外观主题"
        value={[pendingTheme]}
      />

      <XGUIActionSheet
        actions={[
          {
            deferUntilClosed: true,
            destructive: true,
            label: "退出登录",
            onPress: () => void handleLogout(),
          },
        ]}
        description="确定要退出当前账号吗？"
        onOpenChange={setLogoutSheetOpen}
        open={logoutSheetOpen}
        title="退出登录"
      />

      <XGUIActionSheet
        actions={[
          {
            label: checkOnly ? "关闭" : "更新",
            onBeforePress: () => {
              updateConfirmedRef.current = true
            },
            onPress: startAvailableUpdate,
          },
        ]}
        description={
          appUpdate.release
            ? `当前版本 ${appUpdate.installedVersion.version}，最新版本 ${appUpdate.release.version}`
            : undefined
        }
        onOpenChange={(open) => {
          if (!open && appUpdate.status === "available") {
            if (updateConfirmedRef.current) updateConfirmedRef.current = false
            else appUpdate.cancelUpdate()
          }
        }}
        open={appUpdate.status === "available"}
        title={checkOnly ? "发现正式版更新，当前版本仅查看" : "发现新版本，是否更新？"}
      />

      <AppUpdateDialog
        onCancel={appUpdate.cancelUpdate}
        progress={appUpdate.progress}
        release={appUpdate.release}
        status={appUpdate.status}
      />
    </>
  )
}
