import { Redirect } from "expo-router"
import { useSessionScope } from "@/providers/sdk-workspace"

export default function IndexScreen() {
  const sdk = useSessionScope()
  if (!sdk) return null
  return <Redirect href={sdk.session ? "/messages" : "/login"} />
}
