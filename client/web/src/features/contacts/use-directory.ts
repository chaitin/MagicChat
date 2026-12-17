import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react"
import {
  ClientDataRequestError,
  listClientContacts,
  type ClientUser,
  type ContactApp,
  type ContactGroup,
} from "@/lib/client-data-api"
import { sdkDirectory } from "@/sdk/contacts"
import { useSdk } from "@/sdk/context"
import { hydrateContactGroupUsers } from "@/features/profile/projections"
import type { useUserProfiles } from "@/features/profile/use-user-profiles"

type Options = {
  profiles: ReturnType<typeof useUserProfiles>
  setMe: Dispatch<SetStateAction<ClientUser | null>>
  handleError: (error: unknown, message: string) => ClientDataRequestError
  mountedRef: RefObject<boolean>
  entitySnapshotGenerationRef: RefObject<number>
  conversationAccountGenerationRef: RefObject<number>
}
export function useDirectory({
  profiles,
  setMe,
  handleError,
  mountedRef,
  entitySnapshotGenerationRef,
  conversationAccountGenerationRef,
}: Options) {
  const sdk = useSdk()
  const { usersById, sdkPresence, ensureDirectoryUsers, getUser } = profiles
  const [contactApps, setContactApps] = useState<ContactApp[]>([])
  const [contactGroups, setContactGroups] = useState<ContactGroup[]>([])
  const [contactUserIds, setContactUserIds] = useState<string[]>([])
  const [contactsError, setContactsError] =
    useState<ClientDataRequestError | null>(null)
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsRefreshing, setContactsRefreshing] = useState(false)
  const contactSnapshotSequenceRef = useRef(0)
  const contacts = useMemo(
    () =>
      contactUserIds.flatMap((id) => {
        const user = usersById[id]
        return user ? [user] : []
      }),
    [contactUserIds, usersById]
  )
  const visibleContactGroups = useMemo(
    () => hydrateContactGroupUsers(contactGroups, contactApps, usersById),
    [contactApps, contactGroups, usersById]
  )
  const resetDirectory = useCallback(() => {
    contactSnapshotSequenceRef.current++
    setContactApps([])
    setContactGroups([])
    setContactUserIds([])
    setContactsError(null)
    setContactsLoading(false)
    setContactsRefreshing(false)
  }, [])
  const refreshContacts = useCallback(
    async (options?: { forceUsers?: boolean }) => {
      const requestedAt = Date.now()
      let entityGeneration = entitySnapshotGenerationRef.current
      const accountGeneration = conversationAccountGenerationRef.current
      const sequence = ++contactSnapshotSequenceRef.current
      const isCurrent = () =>
        mountedRef.current &&
        accountGeneration === conversationAccountGenerationRef.current &&
        sequence === contactSnapshotSequenceRef.current
      const isInitialLoad =
        contacts.length === 0 &&
        contactApps.length === 0 &&
        contactGroups.length === 0
      setContactsError(null)
      setContactsLoading(isInitialLoad)
      setContactsRefreshing(!isInitialLoad)

      try {
        const load = sdk ? () => sdkDirectory(sdk.client) : listClientContacts
        let nextContacts = await load()
        while (
          isCurrent() &&
          entityGeneration !== entitySnapshotGenerationRef.current
        ) {
          entityGeneration = entitySnapshotGenerationRef.current
          nextContacts = await load()
        }
        if (!isCurrent()) return
        setContactApps((current) =>
          sdk
            ? nextContacts.apps.map((item) => ({
                ...item,
                online: sdkPresence.current.get("app:" + item.id)?.online,
              }))
            : nextContacts.apps.map((item) => ({
                ...item,
                entityRevision: current.find((value) => value.id === item.id)
                  ?.entityRevision,
              }))
        )
        setContactGroups((current) =>
          sdk
            ? nextContacts.groups
            : nextContacts.groups.map((item) => ({
                ...item,
                entityRevision: current.find((value) => value.id === item.id)
                  ?.entityRevision,
              }))
        )
        setContactUserIds(nextContacts.userIds)
        await ensureDirectoryUsers(
          nextContacts.userIds,
          !!options?.forceUsers,
          requestedAt,
          isCurrent
        )
        if (!isCurrent()) return
        setMe((current) => {
          const profile = current ? getUser(current.id) : undefined
          return current && profile
            ? {
                ...current,
                avatar: profile.avatar,
                email: profile.email,
                name: profile.name,
                nickname: profile.nickname,
                phone: profile.phone,
              }
            : current
        })
        if ("stale" in nextContacts && nextContacts.stale) {
          throw new ClientDataRequestError("通讯录未能完整更新")
        }
        return nextContacts.groups
      } catch (error) {
        if (!isCurrent()) return
        const requestError = handleError(error, "加载通讯录失败")
        setContactsError(requestError)
        throw requestError
      } finally {
        if (isCurrent()) {
          setContactsLoading(false)
          setContactsRefreshing(false)
        }
      }
    },
    [
      contactApps.length,
      contactGroups.length,
      contacts.length,
      sdk,
      ensureDirectoryUsers,
      getUser,
      setMe,
      sdkPresence,
      mountedRef,
      entitySnapshotGenerationRef,
      conversationAccountGenerationRef,
      handleError,
    ]
  )
  return {
    contacts,
    contactApps,
    visibleContactGroups,
    contactsError,
    contactsLoading,
    contactsRefreshing,
    refreshContacts,
    resetDirectory,
    setContactApps,
    setContactGroups,
  }
}
