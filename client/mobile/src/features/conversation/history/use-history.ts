import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AppState } from "react-native"
import { createMessageTail } from "../../../../../shared/message-tail"
import { Image as PreviewImage, type ImageRef } from "expo-image"
import { measureMobilePerf } from "@/diagnostics/mobile-perf"
import { trackResource } from "@/diagnostics/mobile-memory"
import type { ClientContacts, ClientConversation, ClientUser } from "@/core/models"
import {
  createHistoryPresenter,
  collectMessageUserIds,
  createMessageMentionLabelResolver,
  type PresentedMessage,
} from "@/domain/messages/message-presenter"
import type { SDKClient, SDKMessagePage, SDKSession } from "@/adapters/sdk/contracts"
import { observeHistory, PAGE_SIZE, visibleHistoryTargets, type HistorySnapshot } from "./history"
import { historyPageSource } from "./history-page-source"
import { pendingPreviews, previewTargets } from "./pending-previews"
import { observeLocated, type LocatedWindow } from "./message-search"
import { topicSource } from "@/features/conversation/topic/topic-actions"

const emptyContacts: ClientContacts = { apps: [], users: [], groups: [] }

export function useVisibleHistory(messages: HistorySnapshot["messages"], displayed: PresentedMessage[]) {
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set())
  const filter = useMemo(() => visibleHistoryTargets(messages, displayed), [messages, displayed])
  const update = useCallback(
    (ids: ReadonlySet<string>) => {
      setVisible((previous) => filter(previous, ids))
    },
    [filter],
  )
  return { visible, update }
}

type ProfileScope = {
  account: Pick<SDKSession["account"], "userId" | "user">
  client: { contacts: Pick<SDKClient["contacts"], "getUsers" | "getApps"> }
}
export type HistoryScope = ProfileScope & {
  client: Pick<SDKClient, "subscribe" | "attachments" | "state" | "sync"> & {
    messages: Pick<SDKClient["messages"], "list" | "locate" | "observeUIWindow">
  }
}

export function useSDKHistory(
  { client, account }: HistoryScope,
  conversation: ClientConversation,
  anchor = "",
  active = true,
  followLatest?: () => void,
) {
  const [page, setPage] = useState<{ anchor: string; snapshot: HistorySnapshot; window?: LocatedWindow }>()
  const snapshot = page?.anchor === anchor ? page.snapshot : null
  const rowCount = snapshot?.messages.length ?? 0
  useEffect(() => trackResource("historyRows", rowCount), [rowCount])
  // 缩略图只在当前会话内存中保留。SDK 确认或移除任务后，随下次快照释放引用。
  const [previews, setPreviews] = useState<ReadonlyMap<number, ImageRef>>(new Map())
  const loader = useRef<ReturnType<typeof pendingPreviews<ImageRef>> | null>(null)
  const targets = useMemo(() => previewTargets(snapshot?.outbox ?? []), [snapshot?.outbox])
  useEffect(() => {
    setPreviews(new Map())
    const current = pendingPreviews<ImageRef>(
      (localId, signal) => client.attachments.acquire({ type: "pending", localId }, { signal }),
      (uri) => PreviewImage.loadAsync(uri, { maxWidth: 360, maxHeight: 450 }),
      setPreviews,
    )
    loader.current = current
    return () => {
      loader.current = null
      current.close()
    }
  }, [client, conversation.id, anchor])
  useEffect(() => {
    loader.current?.update(targets)
  }, [targets, client, conversation.id, anchor])
  const outbox = useMemo(
    () =>
      (snapshot?.outbox ?? []).map((item) =>
        targets.has(item.localId) ? { ...item, imagePreview: previews.get(item.localId) } : item,
      ),
    [snapshot?.outbox, previews, targets],
  )
  const window = page?.anchor === anchor ? page.window : undefined
  const [attempt, setAttempt] = useState(0)
  const reader = useRef<ReturnType<typeof observeHistory> | null>(null)
  const located = useRef<ReturnType<typeof observeLocated> | null>(null)
  const uiWindow = useRef<ReturnType<NonNullable<SDKClient["messages"]["observeUIWindow"]>> | undefined>(undefined)
  const refresh = useRef<(() => void) | undefined>(undefined)
  const parent = conversation.topic?.parentConversationId
  const scoped = useMemo(() => ({ ...client, messages: {
    ...client.messages,
    list: (...args: Parameters<SDKClient["messages"]["list"]>) =>
      (uiWindow.current?.list ?? client.messages.list)(...args),
    locate: (...args: Parameters<SDKClient["messages"]["locate"]>) =>
      (uiWindow.current?.locate ?? client.messages.locate)(...args),
  } }), [client])
  const source = useMemo(() => historyPageSource(scoped, conversation.id, parent), [scoped, conversation.id, parent])
  // 路由预览失焦时只释放选择观察，历史读取器继续供预览翻页和接收权限变更。
  useEffect(() => {
    if (!active) return
    const window = client.messages.observeUIWindow?.(conversation.id)
    uiWindow.current = window
    refresh.current?.()
    return () => {
      uiWindow.current = undefined
      window?.()
    }
  }, [client, account.userId, conversation.id, parent, anchor, attempt, active])
  const tail = useRef<ReturnType<typeof createMessageTail<SDKMessagePage>> | null>(null)
  useEffect(() => {
    if (anchor || !active) return
    const current = createMessageTail<SDKMessagePage>(scoped, conversation.id, () => PAGE_SIZE, source.applyLatest)
    tail.current = current
    let away: number | undefined
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") away ??= Date.now()
      else {
        if (away !== undefined && Date.now() - away >= 25000) current.resume()
        away = undefined
      }
    })
    return () => {
      sub.remove()
      current.close()
      tail.current = null
    }
  }, [scoped, conversation.id, source, anchor, active, attempt])
  useEffect(() => {
    if (snapshot && !snapshot.isLoading && !snapshot.error)
      tail.current?.update(conversation.lastMessageSeq, snapshot.messages[0]?.seq ?? 0)
  }, [snapshot, conversation.lastMessageSeq, anchor, active, source])
  useEffect(() => {
    if (anchor) {
      const sub = observeLocated(scoped, conversation.id, parent, anchor, (value) => {
        if (value === undefined) {
          setPage(undefined)
          return
        }
        setPage({
          anchor,
          window: value ?? undefined,
          snapshot: {
            messages: value?.messages ?? [],
            outbox: [],
            isLoading: false,
            error: value ? null : Error("无法定位，请检查网络或确认原消息仍可见。"),
            isFetchingOlder: value?.loading === "older",
            hasOlder: !!value?.older,
            olderCursor: value?.messages.at(-1)?.seq,
            olderError: value?.failed === "older" ? Error("加载更早消息失败") : null,
          },
        })
      }, followLatest)
      located.current = sub
      refresh.current = sub.refresh
      return () => {
        located.current = null
        refresh.current = undefined
        sub.close()
      }
    }
    const subscription = observeHistory(source, conversation.id, account.userId, (snapshot) => {
      setPage({ anchor, snapshot })
    })
    reader.current = subscription
    refresh.current = source.refresh
    return () => {
      reader.current = null
      refresh.current = undefined
      subscription.close()
    }
  }, [scoped, account.userId, conversation.id, parent, anchor, attempt, source, followLatest])

  const display = useMemo(() => {
    const source = topicSource(snapshot?.sourceMessage, conversation.topic)
    return snapshot && source ? { ...snapshot, messages: [...snapshot.messages, source] } : snapshot
  }, [snapshot, conversation.topic])
  const presentation = useHistoryPresentation({ client, account }, conversation, display)
  return {
    ...presentation,
    confirmed: snapshot?.messages ?? [],
    outbox,
    isLoading: !snapshot || snapshot.isLoading,
    error: snapshot?.error ?? null,
    olderError: snapshot?.olderError ?? null,
    isFetchingOlder: !!snapshot?.isFetchingOlder,
    hasOlder: !!snapshot?.hasOlder,
    olderCursor: snapshot?.olderCursor,
    pagingWindow: window
      ? {
          more: window.newer,
          loading: !!window.loading,
          failed: window.failed === "newer",
          gap: window.gap,
          onNewer: () => void located.current?.more("newer"),
        }
      : undefined,
    onLoadOlder: () => {
      if (anchor) void located.current?.more("older")
      else reader.current?.older()
    },
    fetchOlder: async () => {
      if (anchor) {
        const next = await located.current?.more("older")
        return { isError: !next || !!next.failed, messages: next?.messages ?? [], more: !!next?.older }
      }
      return reader.current?.fetchOlder() ?? { isError: true, messages: [], more: false }
    },
    onRetry: () => {
      setPage(undefined)
      setAttempt((value) => value + 1)
    },
  }
}

export function useHistoryPresentation(
  { client, account }: ProfileScope,
  conversation: ClientConversation,
  snapshot: Pick<HistorySnapshot, "outbox" | "messages"> | null,
) {
  const [contacts, setContacts] = useState(emptyContacts)
  const currentUser = useMemo<ClientUser>(
    () => ({
      id: account.userId,
      name: account.user.name,
      avatar: account.user.avatar,
      nickname: account.user.nickname,
      email: "",
      phone: "",
      status: "active",
      lastOnlineAt: null,
      createdAt: "",
    }),
    [account.userId, account.user.name, account.user.nickname, account.user.avatar],
  )

  // 只按已加载消息涉及的身份向 SDK 批量取资料，不启动旧的通讯录同步。
  const profileIds = useMemo(() => {
    const messages = snapshot?.messages ?? []
    const users = collectMessageUserIds(messages).filter((id) => id !== account.userId)
    const apps = new Set<string>()
    for (const m of messages) {
      if (m.sender.type === "app") apps.add(m.sender.id)
      if (m.replyTo?.sender.type === "app") apps.add(m.replyTo.sender.id)
    }
    return JSON.stringify([users.sort(), Array.from(apps).sort()])
  }, [snapshot?.messages, account.userId])
  useEffect(() => {
    let active = true
    const [userIds, appIds] = JSON.parse(profileIds) as [string[], string[]]
    void Promise.all([
      userIds.length ? client.contacts.getUsers(userIds).catch(() => []) : [],
      appIds.length ? client.contacts.getApps(appIds).catch(() => []) : [],
    ]).then(([users, apps]) => {
      if (!active) return
      setContacts({
        groups: [],
        users: users.flatMap((u) =>
          u
            ? [
                {
                  type: "user" as const,
                  id: u.id,
                  name: u.name,
                  nickname: u.nickname ?? "",
                  avatar: u.avatar ?? "",
                  email: "",
                  phone: "",
                  lastOnlineAt: null,
                  online: false,
                },
              ]
            : [],
        ),
        apps: apps.flatMap((a) =>
          a
            ? [
                {
                  type: "app" as const,
                  id: a.id,
                  name: a.name,
                  avatar: a.avatar ?? "",
                  description: "",
                  creatorUserId: null,
                  online: false,
                },
              ]
            : [],
        ),
      })
    })
    return () => {
      active = false
    }
  }, [client, profileIds])

  const resolveMentionLabel = useMemo(
    () => createMessageMentionLabelResolver({ contacts, conversation, currentUser }),
    [contacts, conversation, currentUser],
  )
  const rows = snapshot?.messages
  const pending = snapshot?.outbox
  const present = useMemo(
    () => createHistoryPresenter({ contacts, conversation, currentUser, resolveMentionLabel }),
    [contacts, conversation, currentUser, resolveMentionLabel],
  )
  const messages = useMemo(
    () =>
      measureMobilePerf("conversation.present_ms", () =>
        present(rows && pending?.length ? [...pending.map((item) => item.message), ...rows] : (rows ?? [])),
      ),
    [present, rows, pending],
  )
  return { messages, resolveMentionLabel }
}
