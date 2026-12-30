import { useRouter } from "expo-router"
import { AppHeader } from "@/components/navigation/app-header"
import { Projects } from "@/features/projects/projects"
import { useApplicationAccess } from "@/application/session/use-application-access"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(function ProjectsRoute({ session }) {
  const router = useRouter()
  const { read, server, user, generation } = useApplicationAccess(session)
  return (
    <>
      <AppHeader title="项目" onBackPress={() => router.canGoBack() ? router.back() : router.replace("/projects")} />
      <Projects key={generation} read={read} server={server} user={user} />
    </>
  )
})
