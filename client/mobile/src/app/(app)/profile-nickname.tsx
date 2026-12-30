import { useRouter } from "expo-router"
import { SDKSelfProfile } from "@/features/me/sdk-self-profile"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function ProfileNicknameRoute({ session }) {
  const router = useRouter()
  return <SDKSelfProfile inline nickname session={session} onClose={() => router.canGoBack() ? router.back() : router.replace("/profile")} />
})
