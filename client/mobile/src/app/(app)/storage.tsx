import { useContext, useMemo } from "react"
import { AvatarSource } from "@/components/avatar/avatar-source"
import { useRouter } from "expo-router"
import { StorageManagementView } from "@/features/storage/storage-management-view"
import { sdkStorage } from "@/features/storage/sdk-storage"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function Storage({ session }) {
  const { client } = session
  const invalidate = useContext(AvatarSource)?.invalidate
  const service = useMemo(() => sdkStorage(client, invalidate), [client, invalidate])
  const router = useRouter()
  return <StorageManagementView service={service} onBack={() => router.canGoBack() ? router.back() : router.replace("/me")} />
})
