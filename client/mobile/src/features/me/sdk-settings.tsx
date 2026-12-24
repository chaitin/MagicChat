// eslint-disable-next-line import/no-unresolved
import IconRefresh from "@tabler/icons-react-native/IconRefresh"
import { Diagnostics } from "@/diagnostics/session-diagnostics"
import { useEffect, useState } from "react"
import { Alert } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { SettingsView } from "@/features/me/settings-view"
import { confirmAccountExit } from "@/features/accounts/confirm-account-exit"
import { useServers } from "@/providers/server-provider"
import { XGUIListItem, XGUISwitch, useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { serverForAccount } from "@/application/session/accounts"
import { type AccountControls } from "@/providers/sdk-workspace"

type Props = { sdk: AccountControls; session: SDKSession }
export function SDKSettings({ sdk, session }: Props) {
  const { colors } = useXGUITheme()
  const { servers } = useServers()
  const { account } = session
  const [organization, setOrganization] = useState("")
  const { directory: manager, localOnly, isCurrent } = sdk
  const { serverId, serverUrl } = account
  useEffect(() => {
    if (!manager || localOnly) return
    const request = new AbortController()
    const service = manager.createAuth({ serverId, serverUrl })
    void service
      .getInfo(request.signal)
      .then((info) => {
        if (!request.signal.aborted && isCurrent(session)) setOrganization(info.organizationName.trim())
      })
      .catch(() => {})
    return () => request.abort()
  }, [serverId, serverUrl, manager, session, isCurrent, localOnly])
  const [diagnostics, setDiagnostics] = useState(false)
  function allowAuto(value: boolean) {
    if (!value) {
      void sdk.allowAuto(false)
      return
    }
    Alert.alert(
      "下次启动自动恢复当前账号？",
      "恢复时将自动联网，并可能继续发送之前已受理的待发消息。切换账号、关闭登录或退出后会关闭此选项。",
      [
        { text: "取消", style: "cancel" },
        { text: "允许恢复", onPress: () => void sdk.allowAuto(true) },
      ],
    )
  }
  return (
    <SettingsView
      session={sdkAvatarServer(account)}
      currentUserName={account.user.nickname || account.user.name || "当前账号"}
      avatar={account.user.avatar}
      userId={account.userId}
      organizationName={organization || serverForAccount(servers, account)?.name || "当前服务器"}
      isSigningOut={sdk.busy}
      handleLogout={() => sdk.signOut(account, confirmAccountExit)}
      handlesLogoutConfirmation
      checkOnly={!sdk.inPlaceUpdates}
      preferenceItem={
        <XGUIListItem
          icon={({ size, strokeWidth }) => (
            <IconRefresh color={colors.brand} size={size} strokeWidth={strokeWidth} />
          )}
          separator
          title="下次启动自动恢复"
          description={sdk.automatic ? "已保存，重启后直接进入消息页" : undefined}
          trailing={
            <XGUISwitch
              accessibilityLabel="下次启动自动恢复"
              disabled={sdk.busy}
              value={sdk.automatic}
              onValueChange={allowAuto}
            />
          }
        />
      }
    >
      {!sdk.product && diagnostics ? (
        <Diagnostics sdk={sdk} session={session} onClose={() => setDiagnostics(false)} />
      ) : null}
      {sdk.status ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.textSecondary, paddingHorizontal: 18, fontSize: 13 }}
        >
          {sdk.status}
        </Text>
      ) : null}
      {!sdk.product ? (
        <Text
          accessibilityRole="button"
          onPress={() => setDiagnostics(true)}
          style={{ color: colors.textSecondary, fontSize: 13, textAlign: "center", padding: 12 }}
        >
          SDK 诊断
        </Text>
      ) : null}
    </SettingsView>
  )
}
