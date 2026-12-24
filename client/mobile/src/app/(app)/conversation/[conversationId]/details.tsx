import { SDKConversationRoute } from "@/navigation/conversation-routes"
import { sessionRoute } from "@/navigation/runtime-route"

export default sessionRoute(({ session }) => <SDKConversationRoute session={session} details />)
