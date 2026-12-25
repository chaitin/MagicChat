import { useRouter } from "expo-router"
import { AppHeader } from "@/components/navigation/app-header"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function DebugRoute() {
  const router = useRouter()
  return (
    <AppHeader title="调试" onBackPress={() => router.canGoBack() ? router.back() : router.replace("/me")} />
  )
})
