import { SDKDirectoryRoute } from "@/navigation/directory-routes"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(({ session }) => <SDKDirectoryRoute session={session} page="invite" />)
