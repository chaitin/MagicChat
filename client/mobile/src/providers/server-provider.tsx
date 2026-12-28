import { preferenceStrings } from "@/adapters/sdk/preferences"
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"

import { officialServer } from "@/config/server-config"
import { useXGUIToast } from "@/xgui"
import {
  isValidServerUrl,
  normalizeServerUrl,
  OFFICIAL_SERVER_ID,
  type ServerConfig,
} from "@/core/server-model"

const SERVER_STORAGE_KEY = "@magicchat/servers/v1"

type PersistedServerState = {
  customServers: ServerConfig[]
  recentServerId: string | null
  selectedServerId: string
}

type AddServerResult =
  | { server: ServerConfig; status: "added" }
  | { status: "duplicate" | "invalid" | "unavailable" | "save-failed" }

type UpdateServerResult =
  | { server: ServerConfig; status: "updated" }
  | { status: "duplicate" | "invalid" | "not-found" | "unavailable" | "save-failed" }

type ServerContextValue = {
  addServer: (name: string, url: string) => Promise<AddServerResult>
  hasSelectedServerInSession: boolean
  isHydrated: boolean
  markServerAsRecentlyUsed: (id: string) => void
  recentServerId: string | null
  removeServer: (id: string) => Promise<boolean>
  selectedServer: ServerConfig
  selectServer: (id: string) => void
  servers: ServerConfig[]
  updateServer: (id: string, name: string, url: string) => Promise<UpdateServerResult>
}

const ServerContext = createContext<ServerContextValue | null>(null)

function withServers(state: PersistedServerState, customServers: ServerConfig[]): PersistedServerState {
  const valid = (id: string | null) =>
    id === OFFICIAL_SERVER_ID || customServers.some((server) => server.id === id)
  return {
    customServers,
    selectedServerId: valid(state.selectedServerId) ? state.selectedServerId : OFFICIAL_SERVER_ID,
    recentServerId: valid(state.recentServerId) ? state.recentServerId : null,
  }
}

export function ServerProvider({ children }: React.PropsWithChildren) {
  const toast = useXGUIToast()
  const [state, setState] = useState<PersistedServerState>({
    customServers: [],
    selectedServerId: OFFICIAL_SERVER_ID,
    recentServerId: null,
  })
  const { customServers, selectedServerId, recentServerId } = state
  const current = useRef(state)
  const publish = useCallback((next: PersistedServerState) => {
    current.current = next
    setState(next)
  }, [])
  const [hasSelectedServerInSession, setHasSelectedServerInSession] = useState(false)
  const [storage, setStorage] = useState<"loading" | "ready" | "unavailable">("loading")
  const isHydrated = storage !== "loading"
  const writes = useRef(Promise.resolve())
  const confirmed = useRef<string | null>(null)
  const servers = useMemo(() => [officialServer, ...customServers], [customServers])
  const selectedServer = servers.find((server) => server.id === selectedServerId) ?? officialServer

  useEffect(() => {
    let isCancelled = false

    async function hydrate() {
      try {
        const storedValue = await preferenceStrings.getItem(SERVER_STORAGE_KEY)
        const storedState = parsePersistedState(storedValue)

        if (isCancelled) return
        if (storedState) publish(storedState)
        confirmed.current = JSON.stringify(current.current)
        // 仅明确不存在的记录才代表首次安装；读取失败或坏记录不能按空列表写回。
        setStorage(storedValue === null || storedState ? "ready" : "unavailable")
      } catch {
        if (!isCancelled) setStorage("unavailable")
      }
    }

    void hydrate()

    return () => {
      isCancelled = true
    }
  }, [publish])

  // 选择服务器须立即切换登录页；增删改则先落盘。两种写入走同一队列，迟到的旧快照不能覆盖新列表。
  const save = useCallback(
    (edit?: { before: ServerConfig[]; after: ServerConfig[] }) => {
      const job = writes.current.then(async () => {
        const latest = current.current
        if (edit && edit.before !== latest.customServers) return false
        const next = edit ? withServers(latest, edit.after) : latest
        const value = JSON.stringify(next)
        if (confirmed.current === value) return true
        try {
          await preferenceStrings.setItem(SERVER_STORAGE_KEY, value)
          if ((await preferenceStrings.getItem(SERVER_STORAGE_KEY)) !== value) throw Error("server_write_failed")
        } catch {
          confirmed.current = null
          return false
        }
        confirmed.current = value
        if (edit) publish(withServers(current.current, edit.after))
        return true
      })
      writes.current = job.then(() => undefined)
      return job
    },
    [publish],
  )

  const remember = useCallback(
    (change: Partial<Pick<PersistedServerState, "selectedServerId" | "recentServerId">>) => {
      if (storage !== "ready") return
      publish({ ...current.current, ...change })
      void save().then((ok) => {
        if (!ok) toast.show({ message: "本次选择未保存，请检查本机存储后重新选择。", type: "error" })
      })
    },
    [publish, save, storage, toast],
  )

  const addServer = useCallback(
    async (name: string, url: string): Promise<AddServerResult> => {
      if (storage !== "ready") return { status: "unavailable" }
      const normalizedName = name.trim()

      if (!normalizedName || !isValidServerUrl(url)) {
        return { status: "invalid" }
      }

      const normalizedUrl = normalizeServerUrl(url)
      const isDuplicate = servers.some((server) => normalizeServerUrl(server.url) === normalizedUrl)

      if (isDuplicate) {
        return { status: "duplicate" }
      }

      const server: ServerConfig = {
        id: createServerId(),
        isBuiltIn: false,
        name: normalizedName,
        url: normalizedUrl,
      }

      if (!(await save({ before: customServers, after: [...customServers, server] })))
        return { status: "save-failed" }

      return { server, status: "added" }
    },
    [servers, storage, save, customServers],
  )

  const selectServer = useCallback(
    (id: string) => {
      if (!id.trim()) return
      remember({ selectedServerId: id })
      setHasSelectedServerInSession(true)
    },
    [remember],
  )

  const markServerAsRecentlyUsed = useCallback(
    (id: string) => {
      if (servers.some((server) => server.id === id)) {
        remember({ recentServerId: id })
      }
    },
    [servers, remember],
  )

  const removeServer = useCallback(
    async (id: string) => {
      if (storage !== "ready" || id === OFFICIAL_SERVER_ID) return false
      const after = customServers.filter((candidate) => candidate.id !== id)
      return after.length !== customServers.length && save({ before: customServers, after })
    },
    [storage, customServers, save],
  )

  const updateServer = useCallback(
    async (id: string, name: string, url: string): Promise<UpdateServerResult> => {
      if (storage !== "ready") return { status: "unavailable" }
      const normalizedName = name.trim()
      const existingServer = servers.find((server) => server.id === id && !server.isBuiltIn)

      if (!existingServer) {
        return { status: "not-found" }
      }

      if (!normalizedName || !isValidServerUrl(url)) {
        return { status: "invalid" }
      }

      const normalizedUrl = normalizeServerUrl(url)
      const isDuplicate = servers.some(
        (server) => server.id !== id && normalizeServerUrl(server.url) === normalizedUrl,
      )

      if (isDuplicate) {
        return { status: "duplicate" }
      }

      const server: ServerConfig = {
        ...existingServer,
        name: normalizedName,
        url: normalizedUrl,
      }

      const after = customServers.map((candidate) => (candidate.id === id ? server : candidate))
      if (!(await save({ before: customServers, after }))) return { status: "save-failed" }

      return { server, status: "updated" }
    },
    [servers, storage, save, customServers],
  )

  const value = useMemo(
    () => ({
      addServer,
      hasSelectedServerInSession,
      isHydrated,
      markServerAsRecentlyUsed,
      recentServerId,
      removeServer,
      selectedServer,
      selectServer,
      servers,
      updateServer,
    }),
    [
      addServer,
      hasSelectedServerInSession,
      isHydrated,
      markServerAsRecentlyUsed,
      recentServerId,
      removeServer,
      selectedServer,
      selectServer,
      servers,
      updateServer,
    ],
  )

  return <ServerContext.Provider value={value}>{children}</ServerContext.Provider>
}

export function useServers() {
  const value = useContext(ServerContext)

  if (!value) {
    throw new Error("useServers 必须在 ServerProvider 内使用")
  }

  return value
}

function createServerId() {
  return `server-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function parsePersistedState(value: string | null): PersistedServerState | null {
  if (!value) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(value)

    if (!isRecord(parsed) || !Array.isArray(parsed.customServers)) {
      return null
    }

    const seenIds = new Set<string>()
    const seenUrls = new Set<string>([normalizeServerUrl(officialServer.url)])
    const customServers = parsed.customServers.flatMap((candidate) => {
      if (!isStoredServer(candidate)) {
        return []
      }

      const url = normalizeServerUrl(candidate.url)

      if (candidate.id === OFFICIAL_SERVER_ID || seenIds.has(candidate.id) || seenUrls.has(url)) {
        return []
      }

      seenIds.add(candidate.id)
      seenUrls.add(url)

      return [
        {
          id: candidate.id,
          isBuiltIn: false,
          name: candidate.name.trim(),
          url,
        },
      ]
    })
    // 不能把过滤后的残缺列表当成一次完整读取，否则后续选择服务器仍可能覆盖原记录。
    if (customServers.length !== parsed.customServers.length) return null

    const selectedServerId =
      typeof parsed.selectedServerId === "string" &&
      customServers.some((server) => server.id === parsed.selectedServerId)
        ? parsed.selectedServerId
        : OFFICIAL_SERVER_ID

    const recentServerId =
      typeof parsed.recentServerId === "string" &&
      (parsed.recentServerId === OFFICIAL_SERVER_ID ||
        customServers.some((server) => server.id === parsed.recentServerId))
        ? parsed.recentServerId
        : null

    return { customServers, recentServerId, selectedServerId }
  } catch {
    return null
  }
}

function isStoredServer(value: unknown): value is ServerConfig {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    typeof value.url === "string" &&
    isValidServerUrl(value.url)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
