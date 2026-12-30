import { createContext, useContext } from "react"
import type { ContactUser } from "@/lib/client-data-api"

export type UserLookup = {
  ensureUsers: (ids: string[]) => Promise<void>
  usersById: Readonly<Record<string, ContactUser>>
}

export const UserLookupContext = createContext<UserLookup | null>(null)

export function useUserLookup() {
  const lookup = useContext(UserLookupContext)
  if (!lookup) throw new Error("缺少用户资料上下文")
  return lookup
}
