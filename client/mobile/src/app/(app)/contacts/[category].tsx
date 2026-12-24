import { SDKContacts } from "@/navigation/directory-routes"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(({ session }) => <SDKContacts session={session} categoryPage />)
