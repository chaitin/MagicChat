import { createContext, useContext } from "react"
import type { ClientUser } from "@/lib/client-data-api"
export const CurrentUserContext = createContext<ClientUser | null>(null)
export function useCurrentUser() {
  const user = useContext(CurrentUserContext)
  if (!user) throw Error("缺少当前账号")
  return user
}
