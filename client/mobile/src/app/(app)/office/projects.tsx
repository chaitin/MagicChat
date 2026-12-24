import { useRouter } from "expo-router"
import { AppHeader } from "@/components/navigation/app-header"
import { Projects } from "@/features/projects/sdk-office"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function ProjectsRoute({ session }) {
  const router = useRouter()
  return (
    <>
      <AppHeader title="项目" onBackPress={() => router.canGoBack() ? router.back() : router.replace("/projects")} />
      <Projects session={session} />
    </>
  )
})
