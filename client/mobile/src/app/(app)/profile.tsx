import { useRouter } from "expo-router"
import { SDKSelfProfile } from "@/features/me/sdk-self-profile"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function ProfileRoute({ session }) {
  const router = useRouter()
  return <SDKSelfProfile inline session={session} onClose={() => router.canGoBack() ? router.back() : router.replace("/me")} />
})
