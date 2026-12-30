import type { Call, Options, ProfileOptions, Event, OnError } from './common/types.js'
import { profileEvents, type EventSource } from './common/events.js'
import { watchQuery } from './common/subscription.js'

/** 当前账号关联到的原始资料，不含平台显示名或私密联系方式。 */
export type LinkedProfile = {
  id: string
  type: 'user' | 'group' | 'app'
  name: string
  nickname: string | null
  avatar: string | null
}
export interface Profile {
  id: string
  version: number
  name: string
  avatar?: string
}
export interface User extends Profile {
  inDirectory?: boolean
  nickname: string
  email: string
  phone: string
}
export interface App extends Profile {
  description: string
  creator_user_id: string | null
}
export type Roster = Record<'user' | 'app', Record<'owner' | 'admin' | 'member', string[]>>
export interface Group extends Profile {
  joined: boolean
  memberCount?: number
  myRole?: 'owner' | 'admin' | 'member'
  members?: Roster
  visibility: string
  announcement?: string
  posting_policy?: string
}

export type DirectorySummary = {
  userCount: number
  groupCount: number
  joinedGroupCount: number
  publicGroupCount: number
  appCount: number
  ownedAppCount: number
}
export type ContactQuery = { keyword?: string; sort?: 'id' | 'name' }
export type GroupQuery = ContactQuery & { joined?: boolean; visibility?: 'public' | 'private' }
export type AppQuery = ContactQuery & { owner?: 'me' | 'system' | 'others' }
export type MemberQuery = ContactQuery & { type?: 'user' | 'app'; role?: 'owner' | 'admin' | 'member' }
type Entry = { id: string; name: string; avatar?: string; pending?: boolean }
export type UserEntry = Entry & { type: 'user'; nickname?: string }
export type AppEntry = Entry & { type: 'app'; description?: string; creator_user_id?: string | null }
export type GroupEntry = Entry & {
  type: 'group'
  visibility: 'public' | 'private'
  joined: boolean
  memberCount?: number
}
export type MemberEntry = (UserEntry | AppEntry) & { role: 'owner' | 'admin' | 'member' }
export type ContactEntry = UserEntry | GroupEntry | AppEntry
export type ContactWatchQuery =
  | ({ kind: 'users' } & ContactQuery)
  | ({ kind: 'apps' } & AppQuery)
  | ({ kind: 'groups' } & GroupQuery)
  | ({ kind: 'members'; groupId: string } & MemberQuery)
  | ({ kind: 'all'; initial?: 'local' } & ContactQuery)
type Rows<Q extends ContactWatchQuery> = Q['kind'] extends 'users'
  ? UserEntry[]
  : Q['kind'] extends 'groups'
    ? GroupEntry[]
    : Q['kind'] extends 'apps'
      ? AppEntry[]
      : Q['kind'] extends 'members'
        ? MemberEntry[]
        : ContactEntry[]

function affects(e: Event, scope: string, id?: string) {
  const key = id?.toLowerCase()
  if (e.name === 'contacts.changed') {
    if (scope !== 'users' && scope !== 'groups' && scope !== 'apps') return false
    const ids = e.data[scope]
    return e.data.initial || (key ? ids.includes(key) : ids.length > 0)
  }
  if (e.name === 'profiles.changed')
    return e.data.kind === scope && (!key || e.data.ids.includes(key) || e.data.removed.includes(key))
  if (e.name === 'profiles.invalidated')
    return (e.data.scope ?? e.data.type + 's') === scope && (!key || e.data.id === key)
  return false
}

export function contactsAPI(call: Call, source: EventSource) {
  const subscribe = profileEvents(source)
  function profile<T>(kind: 'users' | 'groups' | 'apps') {
    const fetch = (ids: string[], batch: boolean, o: ProfileOptions = {}) =>
      call<(T | null)[]>(kind, { ids, batch, refresh: o.refresh, full: o.full }, o)
    const many = (ids: string[], o?: ProfileOptions) => fetch(ids, true, o)
    const one = async (id: string, o?: ProfileOptions) => (await fetch([id], false, o))[0]
    const watchOne = (id: string, handler: (v: T | null) => void, onError?: OnError) =>
      watchQuery(
        subscribe,
        () => one(id),
        (e) => (e.name === 'connection.changed' && e.data === 'ready') || affects(e, kind, id),
        handler,
        onError,
      )
    return { many, one, watchOne }
  }
  const users = profile<User>('users'),
    groups = profile<Group>('groups'),
    apps = profile<App>('apps')
  const list = <Q extends ContactWatchQuery>(query: Q, o?: Options) =>
    call<Rows<Q>>('contacts.list', query, o)
  function watchList<Q extends ContactWatchQuery>(
    q: Q,
    handler: (entries: Rows<Q>) => void,
    onError?: OnError,
  ) {
    let members: Set<string> | undefined
    let revoked = false
    let full = true
    // 首次只交付本账号已恢复的目录；显式刷新后仍按原规则校准资料。
    const query = { ...q }
    if (query.kind === 'all' && query.initial === 'local') {
      full = false
      delete query.initial
    }
    const targets = new Map<string, { kind: string; id: string }>()
    const relevant = (e: Event) => {
      if (
        q.kind === 'members' &&
        e.name === 'members.revoked' &&
        e.data.groupId === q.groupId.toLowerCase()
      ) {
        // 不等在途资料或下一轮网络校准；也不能让旧结果把名单补回来。
        if (!revoked) {
          revoked = true
          members = new Set()
          handler([] as unknown as Rows<Q>)
        }
        return false
      }
      if (e.name === 'contacts.refreshed') return true
      if (e.name === 'group.changed')
        return (
          q.kind === 'groups' ||
          q.kind === 'all' ||
          (q.kind === 'members' && !e.data.left && q.groupId.toLowerCase() === e.data.groupId)
        )
      if (e.name === 'contacts.changed') return false // 显式刷新完成时统一读一次
      if (q.kind === 'all') return ['users', 'groups', 'apps'].some((k) => affects(e, k))
      if (q.kind !== 'members') return affects(e, q.kind)
      if (affects(e, 'groups', q.groupId)) {
        if (
          revoked &&
          ((e.name === 'profiles.invalidated' && e.data.scope === 'groups') ||
            (e.name === 'profiles.changed' && e.data.removed.includes(q.groupId.toLowerCase())))
        )
          return false
        return true
      }
      if (e.name !== 'profiles.changed' && e.name !== 'profiles.invalidated') return false
      const scope = e.name === 'profiles.changed' ? e.data.kind : (e.data.scope ?? e.data.type + 's')
      if (scope === 'groups' || (q.type && q.type + 's' !== scope)) return false
      if (!members || q.keyword) return true
      const ids = e.name === 'profiles.invalidated' ? [e.data.id] : [...e.data.ids, ...e.data.removed]
      return ids.some((id) => members?.has(scope + ':' + id))
    }
    return watchQuery(
      subscribe,
      async () => {
        // 单个资料落库后的列表更新只读内存，不启动整份列表的网络校准。
        const selected = full ? {} : { targets: [...targets.values()] }
        full = false
        targets.clear()
        revoked = false
        try {
          return await call<Rows<Q>>('contacts.list', { ...query, ...selected })
        } catch (err) {
          const code = (err as { code?: string }).code
          if (q.kind === 'members' && (code === 'not_joined' || code === 'group_unavailable'))
            return [] as unknown as Rows<Q>
          throw err
        }
      },
      (e) => {
        if (!relevant(e)) return false
        if (e.name === 'contacts.refreshed') full = true
        if (e.name === 'profiles.invalidated' && e.data.id) {
          const kind = e.data.scope ?? e.data.type + 's'
          targets.set(kind + ':' + e.data.id, { kind, id: e.data.id })
        }
        return true
      },
      (rows) => {
        if (revoked) return
        if (q.kind === 'members') members = new Set(rows.map((r) => r.type + 's:' + r.id))
        handler(rows)
      },
      onError,
    )
  }
  return {
    getSummary: (o?: Options) => call<DirectorySummary>('contacts.summary', {}, o),
    /** 唯一获取目录快照的入口。并发调用共享结果；失败保留上次提交的目录。 */
    refresh: (o?: Options) =>
      call<DirectorySummary>('contacts.refresh', {}, o),
    getUser: users.one,
    getUsers: users.many,
    getGroup: groups.one,
    getGroups: groups.many,
    getApp: apps.one,
    getApps: apps.many,
    listUsers: (q: ContactQuery = {}, o?: Options) => list({ ...q, kind: 'users' } as const, o),
    listGroups: (q: GroupQuery = {}, o?: Options) => list({ ...q, kind: 'groups' } as const, o),
    listApps: (q: AppQuery = {}, o?: Options) => list({ ...q, kind: 'apps' } as const, o),
    listGroupMembers: (groupId: string, q: MemberQuery = {}, o?: Options) =>
      list({ ...q, groupId, kind: 'members' } as const, o),
    search: (q: ContactQuery & { keyword: string }, o?: Options) => list({ ...q, kind: 'all' } as const, o),
    watch: watchList,
    watchUser: users.watchOne,
    watchGroup: groups.watchOne,
    watchApp: apps.watchOne,
  }
}
