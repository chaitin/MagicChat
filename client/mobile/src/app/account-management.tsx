import { SDKAccountsScreen } from "@/features/accounts/sdk-account-screens"
import { useAccountControls } from "@/providers/sdk-workspace"

export default function AccountsRoute() {
  const sdk = useAccountControls()
  return sdk ? <SDKAccountsScreen sdk={sdk} /> : null
}
