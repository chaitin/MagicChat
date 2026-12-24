import { Redirect, useLocalSearchParams } from "expo-router"
import { SDKLoginScreen } from "@/features/accounts/sdk-account-screens"
import { useAccountControls } from "@/providers/sdk-workspace"
import { useServers } from "@/providers/server-provider"

export default function LoginRoute() {
  const sdk = useAccountControls()
  const { selectedServer } = useServers()
  const { mode, reauth } = useLocalSearchParams<{ mode?: string; reauth?: string }>()
  // 已登录时只有主动添加账号可以展示表单，普通登录页不能再要求第二次认证。
  if (!sdk) return null
  if (sdk.session && mode !== "add-account") return <Redirect href="/messages" />
  return (
    <SDKLoginScreen
      key={JSON.stringify([selectedServer.id, selectedServer.url, mode, reauth])}
      sdk={sdk}
      adding={mode === "add-account"}
      retryLogin={reauth === "1"}
    />
  )
}
