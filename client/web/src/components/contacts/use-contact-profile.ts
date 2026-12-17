import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useSdk } from "@/sdk/context"
import { useAppPresence } from "@/sdk/use-app-presence"
import { sdkApp, sdkGroup } from "@/sdk/contacts"
import { resolveClientEntities } from "@/lib/client-api/entity-sync"
import {
  resolveActiveDirectoryItem,
  type ActiveDirectoryItem,
  type DirectorySelection,
} from "./contact-directory"
import {
  selectEntityProfile,
  type EntityProfileResult,
} from "../../../../shared/entity-profile-result"

export function useContactProfile(
  input: Parameters<typeof useContactProfileResult>[0]
) {
  return useContactProfileResult(input).profile
}

export function useContactProfileResult({
  selection,
  cached,
  accountId,
}: {
  selection: DirectorySelection | null
  cached: ActiveDirectoryItem | null
  accountId: string
}) {
  const sdk = useSdk()
  const cachedRevision = cached
    ? ((cached.type === "app"
        ? cached.app.entityRevision
        : cached.type === "group"
          ? cached.group.entityRevision
          : cached.contact.entityRevision) ?? 0)
    : null
  const cachedRevisionRef = useRef(cachedRevision)
  useLayoutEffect(() => {
    cachedRevisionRef.current = cachedRevision
  }, [cachedRevision])
  const lookupKey = JSON.stringify([accountId, selection])
  const [failure, setFailure] = useState<string | null>(null)
  const online = useAppPresence(
    selection?.type === "app" ? selection.id : undefined
  )
  const [lookup, setLookup] = useState<{
    key: string
    result: EntityProfileResult<ActiveDirectoryItem>
  } | null>(null)
  useEffect(() => {
    if (!selection || selection.type === "user") return
    let active = true
    const failed = () => {
      if (!active) return
      setFailure(lookupKey)
      toast.error("无法加载资料，请重试")
    }
    const revisionAtStart = cachedRevisionRef.current
    if (sdk) {
      const publish = (
        profile: ActiveDirectoryItem | null,
        version?: number
      ) => {
        setLookup({
          key: lookupKey,
          result: {
            profile,
            revision: version ?? cachedRevisionRef.current ?? 0,
            cachedRevision: cachedRevisionRef.current,
          },
        })
      }
      const contacts = sdk.client.contacts
      return selection.type === "app"
        ? contacts.watchApp(
            selection.id,
            (row) =>
              publish(row && { type: "app", app: sdkApp(row) }, row?.version),
            failed
          )
        : contacts.watchGroup(
            selection.id,
            (row) =>
              publish(
                row && { type: "group", group: sdkGroup(row) },
                row?.version
              ),
            failed
          )
    }
    void resolveClientEntities([selection])
      .then((snapshot) => {
        if (!active) return
        const profile = resolveActiveDirectoryItem(
          selection,
          snapshot.apps,
          [],
          snapshot.groups
        )
        const revision =
          snapshot.versions[`${selection.type}:${selection.id}`] ??
          revisionAtStart ??
          0
        // Detail-only reads must never mutate shared contacts, conversations or permissions.
        setLookup({
          key: lookupKey,
          result: { profile, revision, cachedRevision: revisionAtStart },
        })
        if (
          !profile &&
          cachedRevisionRef.current === revisionAtStart &&
          revision >= (revisionAtStart ?? 0)
        ) {
          toast.error("资料不存在或无权查看")
        }
      })
      .catch(failed)
    return () => {
      active = false
    }
  }, [selection, lookupKey, sdk])

  const profile = selectEntityProfile(
    cached,
    cachedRevision,
    lookup?.key === lookupKey ? lookup.result : null
  )
  const loading = lookup?.key !== lookupKey && failure !== lookupKey
  if (sdk && profile?.type === "app") {
    return {
      loading,
      profile: {
        ...profile,
        app: { ...profile.app, online },
      },
    }
  }
  return { loading, profile }
}
