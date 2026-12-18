import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import {
  resolveClientUsers,
  type ClientDataRequestError,
  type ContactUser,
} from "@/lib/client-data-api"
import { sdkUsers } from "@/sdk/contacts"
import { useSdk } from "@/sdk/context"
import { USER_PROFILE_BATCH_SIZE } from "../../../../shared/directory-sync"
const userProfileCacheTtlMs = 5 * 60 * 1_000
const unavailableUserCacheTtlMs = 30 * 1_000

type CachedUserProfile = {
  fetchedAt: number
  profile: ContactUser
  updatedAt: string
}

type UserProfileDeferred = {
  promise: Promise<void>
  reject: (error: unknown) => void
  resolve: () => void
}
export function useUserProfiles(
  handleError: (error: unknown, message: string) => ClientDataRequestError
) {
  const sdk = useSdk()
  const sdkPresence = useRef(
    new Map<string, { online: boolean; lastOnlineAt: string | null }>()
  )
  const [usersById, setUsersById] = useState<Record<string, ContactUser>>({})
  const userCacheRef = useRef<Map<string, CachedUserProfile>>(new Map())
  // SDK 自行处理缺失资料，只有独立工作区的 HTTP 查询需要负缓存。
  const [unavailableUsers] = useState(() =>
    sdk ? null : new Map<string, number>()
  )
  const requiredUserVersionsRef = useRef<Map<string, string>>(new Map())
  const pendingUserIdsRef = useRef<Set<string>>(new Set())
  const ensureUsersRef = useRef<(userIds: string[]) => Promise<void>>(
    async () => undefined
  )
  const userDeferredsRef = useRef<Map<string, UserProfileDeferred>>(new Map())
  const userFlushScheduledRef = useRef(false)
  const lifetime = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const pending = pendingUserIdsRef.current
    const deferreds = userDeferredsRef.current
    return () => {
      controller.abort()
      pending.clear()
      for (const deferred of deferreds.values()) deferred.resolve()
      deferreds.clear()
      userFlushScheduledRef.current = false
    }
  }, [])
  const cacheUserProfiles = useCallback(
    (profiles: ContactUser[], updatedAt = "") => {
      const now = Date.now()
      let changed = false
      for (const profile of profiles) {
        const current = userCacheRef.current.get(profile.id)
        if (
          (current?.profile.entityRevision ?? 0) >
            (profile.entityRevision ?? 0) &&
          (!updatedAt ||
            compareUserVersions(current?.updatedAt ?? "", updatedAt) >= 0)
        )
          continue
        if (
          current &&
          updatedAt &&
          current.updatedAt &&
          compareUserVersions(current.updatedAt, updatedAt) > 0
        ) {
          continue
        }
        const requiredVersion = requiredUserVersionsRef.current.get(profile.id)
        if (
          requiredVersion &&
          (!updatedAt || compareUserVersions(updatedAt, requiredVersion) < 0)
        ) {
          continue
        }
        userCacheRef.current.set(profile.id, {
          fetchedAt: now,
          profile: {
            ...profile,
            entityRevision: Math.max(
              profile.entityRevision ?? 0,
              current?.profile.entityRevision ?? 0
            ),
          },
          updatedAt: updatedAt || current?.updatedAt || "",
        })
        unavailableUsers?.delete(profile.id)
        if (requiredVersion) requiredUserVersionsRef.current.delete(profile.id)
        changed = true
      }
      if (changed) {
        setUsersById(
          Object.fromEntries(
            Array.from(userCacheRef.current, ([id, value]) => [
              id,
              value.profile,
            ])
          )
        )
      }
    },
    [unavailableUsers]
  )

  const flushPendingUsers = useCallback(
    async (signal: AbortSignal) => {
      if (signal.aborted) return
      userFlushScheduledRef.current = false
      const ids = Array.from(pendingUserIdsRef.current)
      pendingUserIdsRef.current.clear()
      for (
        let index = 0;
        index < ids.length;
        index += USER_PROFILE_BATCH_SIZE
      ) {
        const batch = ids.slice(index, index + USER_PROFILE_BATCH_SIZE)
        // The ordinary profile endpoint has no entity revision; retain the request-start version so a racing event still wins.
        const revisions = sdk
          ? null
          : new Map(
              batch.map((id) => [
                id,
                userCacheRef.current.get(id)?.profile.entityRevision,
              ])
            )
        try {
          const users = sdk
            ? await sdkUsers(sdk.client, batch)
            : await resolveClientUsers(batch)
          if (signal.aborted) return
          if (sdk) {
            for (const user of users) {
              const cached = sdkPresence.current.get("user:" + user.id)
              user.online = cached?.online ?? user.id === sdk.identity.user.id
              user.lastOnlineAt = cached?.lastOnlineAt ?? null
            }
            cacheUserProfiles(users)
          }
          const returnedIds = new Set(users.map((user) => user.id))
          const staleIds: string[] = []
          if (revisions)
            for (const user of users) {
              const requiredVersion = requiredUserVersionsRef.current.get(
                user.id
              )
              cacheUserProfiles(
                [{ ...user, entityRevision: revisions.get(user.id) }],
                user.updatedAt
              )
              if (
                requiredVersion &&
                compareUserVersions(user.updatedAt, requiredVersion) < 0
              ) {
                staleIds.push(user.id)
              }
            }
          const unavailableUntil = Date.now() + unavailableUserCacheTtlMs
          let removedCachedUser = false
          for (const id of batch) {
            if (!returnedIds.has(id)) {
              unavailableUsers?.set(id, unavailableUntil)
              requiredUserVersionsRef.current.delete(id)
              removedCachedUser =
                userCacheRef.current.delete(id) || removedCachedUser
            }
            userDeferredsRef.current.get(id)?.resolve()
            userDeferredsRef.current.delete(id)
          }
          if (removedCachedUser) {
            setUsersById(
              Object.fromEntries(
                Array.from(userCacheRef.current, ([id, value]) => [
                  id,
                  value.profile,
                ])
              )
            )
          }
          if (staleIds.length > 0) {
            window.setTimeout(() => {
              if (signal.aborted) return
              void ensureUsersRef.current(staleIds).catch(() => undefined)
            }, 50)
          }
        } catch (error) {
          if (signal.aborted) return
          const requestError = handleError(error, "加载用户资料失败")
          for (const id of batch) {
            userDeferredsRef.current.get(id)?.reject(requestError)
            userDeferredsRef.current.delete(id)
          }
        }
      }
    },
    [cacheUserProfiles, handleError, sdk, unavailableUsers]
  )

  const ensureUsers = useCallback(
    async (rawUserIds: string[]) => {
      const signal = lifetime.current?.signal
      if (!signal || signal.aborted) return
      const now = Date.now()
      const promises: Promise<void>[] = []
      for (const id of new Set(rawUserIds.map((value) => value.trim()))) {
        if (!id) continue
        const cached = userCacheRef.current.get(id)
        if (
          cached &&
          (sdk
            ? cached.fetchedAt > 0
            : now - cached.fetchedAt < userProfileCacheTtlMs)
        )
          continue
        if ((unavailableUsers?.get(id) ?? 0) > now) continue
        let deferred = userDeferredsRef.current.get(id)
        if (!deferred) {
          let resolve!: () => void
          let reject!: (error: unknown) => void
          const promise = new Promise<void>((resolvePromise, rejectPromise) => {
            resolve = resolvePromise
            reject = rejectPromise
          })
          deferred = { promise, reject, resolve }
          userDeferredsRef.current.set(id, deferred)
          pendingUserIdsRef.current.add(id)
        }
        promises.push(deferred.promise)
      }
      if (
        pendingUserIdsRef.current.size > 0 &&
        !userFlushScheduledRef.current
      ) {
        userFlushScheduledRef.current = true
        queueMicrotask(() => void flushPendingUsers(signal))
      }
      await Promise.all(promises)
    },
    [flushPendingUsers, sdk, unavailableUsers]
  )
  useEffect(() => {
    ensureUsersRef.current = ensureUsers
  }, [ensureUsers])

  const getUser = useCallback(
    (userId: string) => userCacheRef.current.get(userId)?.profile,
    []
  )

  const invalidateUsers = useCallback(
    (userIds: string[], updatedAt = "") => {
      const refreshIds: string[] = []
      for (const id of userIds) {
        const cached = userCacheRef.current.get(id)
        const pending = userDeferredsRef.current.has(id)
        if (!cached && !pending) continue
        if (updatedAt) {
          const currentRequired = requiredUserVersionsRef.current.get(id)
          if (
            !currentRequired ||
            compareUserVersions(updatedAt, currentRequired) > 0
          ) {
            requiredUserVersionsRef.current.set(id, updatedAt)
          }
        }
        if (cached) cached.fetchedAt = 0
        unavailableUsers?.delete(id)
        refreshIds.push(id)
      }
      if (refreshIds.length > 0) {
        void ensureUsers(refreshIds).catch(() => undefined)
      }
    },
    [ensureUsers, unavailableUsers]
  )

  const updateUserPresence = useCallback(
    (userId: string, online: boolean, lastOnlineAt?: string | null) => {
      const cached = userCacheRef.current.get(userId)
      if (!cached) return
      const profile = {
        ...cached.profile,
        lastOnlineAt:
          lastOnlineAt === undefined
            ? cached.profile.lastOnlineAt
            : lastOnlineAt,
        online,
      }
      userCacheRef.current.set(userId, { ...cached, profile })
      setUsersById((current) => ({ ...current, [userId]: profile }))
    },
    []
  )
  const removeUser = useCallback(
    (id: string) => {
      userCacheRef.current.delete(id)
      unavailableUsers?.set(id, Date.now() + unavailableUserCacheTtlMs)
      setUsersById((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
    },
    [unavailableUsers]
  )
  const resetOnlineUsers = useCallback(() => {
    const online = Array.from(userCacheRef.current.values()).filter(
      (v) => v.profile.online
    )
    cacheUserProfiles(online.map((v) => ({ ...v.profile, online: false })))
  }, [cacheUserProfiles])
  const ensureDirectoryUsers = useCallback(
    async (
      ids: string[],
      force: boolean,
      requestedAt: number,
      isCurrent: () => boolean
    ) => {
      const userIds = force
        ? [...new Set([...ids, ...userCacheRef.current.keys()])]
        : ids
      for (const id of userIds) {
        unavailableUsers?.delete(id)
        const cached = userCacheRef.current.get(id)
        if (force && cached && cached.fetchedAt < requestedAt)
          cached.fetchedAt = 0
      }
      await ensureUsers(userIds)
      if (!isCurrent() || !unavailableUsers) return
      // Finish any pre-activation lookup first, then bypass its negative cache.
      const missing = ids.filter((id) => !userCacheRef.current.has(id))
      if (missing.length) {
        for (const id of missing) unavailableUsers.delete(id)
        await ensureUsers(missing)
      }
    },
    [ensureUsers, unavailableUsers]
  )
  return {
    usersById,
    ensureUsers,
    getUser,
    cacheUserProfiles,
    invalidateUsers,
    updateUserPresence,
    sdkPresence,
    removeUser,
    resetOnlineUsers,
    ensureDirectoryUsers,
  }
}
function compareUserVersions(left: string, right: string) {
  const leftMatch = left.match(/^(.*?)(?:\.(\d+))?Z$/)
  const rightMatch = right.match(/^(.*?)(?:\.(\d+))?Z$/)
  if (leftMatch && rightMatch && leftMatch[1] === rightMatch[1]) {
    const leftFraction = (leftMatch[2] ?? "").padEnd(9, "0").slice(0, 9)
    const rightFraction = (rightMatch[2] ?? "").padEnd(9, "0").slice(0, 9)
    return leftFraction.localeCompare(rightFraction)
  }
  const leftTime = Date.parse(left)
  const rightTime = Date.parse(right)
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime)) {
    return leftTime - rightTime
  }
  return left.localeCompare(right)
}
