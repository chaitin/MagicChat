import { useNavigation, useRouter } from "expo-router"
import { useEffect, useState } from "react"
import { Alert, BackHandler } from "react-native"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import { AccountDeactivationForm } from "@/features/me/account-deactivation-form"
import type { AccountScope, SDKClient } from "@/adapters/sdk/contracts"
import type { AccountControls } from "@/providers/sdk-workspace"

export function SDKDeactivationScreen({
  sdk,
  session,
}: {
  sdk: AccountControls
  session: AccountScope<{ account: Pick<SDKClient["account"], "getMe"> }>
}) {
  const { client, account } = session
  const router = useRouter()
  const navigation = useNavigation()
  const [email, setEmail] = useState<string | null>()
  useEffect(() => {
    let live = true
    void client.account.getMe().then(
      (me) => {
        if (live) setEmail(me.id === account.userId ? me.email.trim() || null : null)
      },
      () => {
        if (live) setEmail(null)
      },
    )
    return () => {
      live = false
    }
  }, [client, account.userId])
  useEffect(() => {
    if (!sdk.busy) return
    const stop = BackHandler.addEventListener("hardwareBackPress", () => true)
    return () => stop.remove()
  }, [sdk.busy])
  const back = () => (router.canGoBack() ? router.back() : router.replace("/me"))
  if (!email)
    return (
      <>
        <AppHeader title="注销账号" onBackPress={back} />
        <ContentState
          loading={email === undefined}
          message={email === undefined ? "正在核对当前账号" : "无法核对当前账号邮箱，请返回重试。"}
        />
      </>
    )
  return (
    <AccountDeactivationForm
      email={email}
      status={sdk.status}
      onBack={back}
      send={() => sdk.requestDeactivationCode(email)}
      confirm={async (code) => {
        const allowed = await new Promise<boolean>((resolve) =>
          Alert.alert(
            "确认永久注销当前账号？",
            "这会注销服务器上的账号，不是退出登录。注销后无法自行恢复。",
            [
              { text: "取消", style: "cancel", onPress: () => resolve(false) },
              { text: "确认注销", style: "destructive", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          ),
        )
        if (!allowed || !navigation.isFocused()) return false
        return sdk.deactivate(email, code)
      }}
    />
  )
}
