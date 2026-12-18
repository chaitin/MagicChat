import {
  useEffect,
  useEffectEvent,
  type Dispatch,
  type SetStateAction,
} from "react"
import type { ContactApp } from "@/lib/client-data-api"
import { useSdk } from "@/sdk/context"
import type { useUserProfiles } from "./use-user-profiles"

export function useProfileEvents(
  profiles: ReturnType<typeof useUserProfiles>,
  setContactApps: Dispatch<SetStateAction<ContactApp[]>>,
  refreshMe: () => Promise<unknown>
) {
  const sdk = useSdk()
  const { invalidateUsers, updateUserPresence, resetOnlineUsers, sdkPresence } =
    profiles
  const refreshOwnProfile = useEffectEvent(() => {
    void refreshMe().catch(() => undefined)
  })
  useEffect(() => {
    if (!sdk) return
    const presence = sdkPresence.current
    const stop = sdk.client.subscribe((event) => {
      if (event.name === "profiles.changed" && event.data.kind === "users") {
        invalidateUsers([...event.data.ids, ...event.data.removed])
      } else if (
        event.name === "profiles.invalidated" &&
        (event.data.scope === "users" || event.data.type === "user")
      ) {
        if (event.data.id === sdk.identity.user.id) refreshOwnProfile()
        else invalidateUsers([event.data.id])
      } else if (event.name === "presence.changed") {
        const { kind, id, online, last_online_at } = event.data
        if (online == null) presence.delete(kind + ":" + id)
        else
          presence.set(kind + ":" + id, {
            online,
            lastOnlineAt: last_online_at ?? null,
          })
        if (kind === "user") updateUserPresence(id, !!online, last_online_at)
        else
          setContactApps((rows) =>
            rows.map((row) =>
              row.id === id ? { ...row, online: online ?? undefined } : row
            )
          )
      } else if (event.name === "presence.reset") {
        presence.clear()
        resetOnlineUsers()
        setContactApps((rows) =>
          rows.map((row) => ({ ...row, online: undefined }))
        )
      }
    })
    return () => {
      stop()
      presence.clear()
    }
  }, [
    sdk,
    invalidateUsers,
    updateUserPresence,
    resetOnlineUsers,
    sdkPresence,
    setContactApps,
  ])
}
