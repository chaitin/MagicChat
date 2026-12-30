import * as React from "react"

import { normalizeMessageCreatedEventPayload } from "@/lib/client-data-api"
import { useRealtime } from "@/lib/realtime-context"
import { useSdk } from "@/sdk/context"

const STATUS_TTL_MS = 5_000
const STATUS_HEARTBEAT_MS = 3_000

type StatusSender = { id: string; type: string }
type ConversationStatus = { status: string; sender: StatusSender }
type ConversationStatuses = Record<string, ConversationStatus>

function createConversationStatusStore() {
  let snapshot: ConversationStatuses = {}
  const listeners = new Set<() => void>()

  return {
    getSnapshot: () => snapshot,
    replace(next: ConversationStatuses) {
      snapshot = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

function readStatus(payload: unknown) {
  if (!payload || typeof payload !== "object") return null
  const value = payload as Record<string, unknown>
  const sender = value.sender
  if (
    typeof value.conversation_id !== "string" ||
    typeof value.status !== "string" ||
    !sender ||
    typeof sender !== "object" ||
    typeof (sender as Record<string, unknown>).id !== "string" ||
    typeof (sender as Record<string, unknown>).type !== "string"
  )
    return null
  return {
    conversationId: value.conversation_id,
    status: value.status,
    sender: sender as StatusSender,
  }
}

export function useConversationStatus({
  conversationId,
  supported,
}: {
  conversationId: string
  supported: boolean
}) {
  const { ready, sendRealtimeRequest, subscribeRealtimeEvent } = useRealtime()
  const typing = useSdk()?.client.typing
  const sending = React.useRef(false)
  const [statusStore] = React.useState(createConversationStatusStore)
  const statuses = React.useSyncExternalStore(
    statusStore.subscribe,
    statusStore.getSnapshot,
    statusStore.getSnapshot
  )
  const expiryTimersRef = React.useRef(new Map<string, number>())
  const focusedRef = React.useRef(false)
  const hasDraftRef = React.useRef(false)
  const heartbeatRef = React.useRef<number | null>(null)

  const clearStatus = React.useCallback(
    (id: string) => {
      const timer = expiryTimersRef.current.get(id)
      if (timer !== undefined) window.clearTimeout(timer)
      expiryTimersRef.current.delete(id)
      const current = statusStore.getSnapshot()
      if (!(id in current)) return
      const next = { ...current }
      delete next[id]
      statusStore.replace(next)
    },
    [statusStore]
  )

  React.useEffect(() => {
    if (typing) return
    const unsubscribeStatus = subscribeRealtimeEvent(
      "conversation.status",
      (payload) => {
        const event = readStatus(payload)
        if (!event) return
        const oldTimer = expiryTimersRef.current.get(event.conversationId)
        if (oldTimer !== undefined) window.clearTimeout(oldTimer)
        const next = {
          ...statusStore.getSnapshot(),
          [event.conversationId]: {
            status: event.status,
            sender: event.sender,
          },
        }
        statusStore.replace(next)
        expiryTimersRef.current.set(
          event.conversationId,
          window.setTimeout(
            () => clearStatus(event.conversationId),
            STATUS_TTL_MS
          )
        )
      }
    )
    const unsubscribeMessage = subscribeRealtimeEvent(
      "message.created",
      (payload) => {
        try {
          const message = normalizeMessageCreatedEventPayload(payload)
          const current = statusStore.getSnapshot()[message.conversationId]
          if (
            current &&
            current.sender.id === message.sender.id &&
            current.sender.type === message.sender.type
          ) {
            clearStatus(message.conversationId)
          }
        } catch {
          // Ignore malformed realtime events.
        }
      }
    )
    return () => {
      unsubscribeStatus()
      unsubscribeMessage()
    }
  }, [clearStatus, statusStore, subscribeRealtimeEvent, typing])

  React.useEffect(() => {
    if (!typing || !supported || !conversationId) return
    const off = typing.watch(conversationId, (value) => {
      statusStore.replace(value ? { [conversationId]: value } : {})
    })
    return () => {
      off()
      clearStatus(conversationId)
    }
  }, [clearStatus, conversationId, statusStore, supported, typing])

  const stopHeartbeat = React.useCallback(() => {
    if (typing && sending.current) {
      sending.current = false
      void typing.stop(conversationId).catch(() => {})
    }
    if (heartbeatRef.current !== null)
      window.clearInterval(heartbeatRef.current)
    heartbeatRef.current = null
  }, [conversationId, typing])

  const sendStatus = React.useCallback(() => {
    if (
      !supported ||
      !conversationId ||
      !ready ||
      document.visibilityState !== "visible"
    )
      return
    void sendRealtimeRequest("conversation.status", {
      conversation_id: conversationId,
      status: "正在输入",
    }).catch(() => undefined)
  }, [conversationId, ready, sendRealtimeRequest, supported])
  const sendStatusRef = React.useRef(sendStatus)
  React.useEffect(() => {
    sendStatusRef.current = sendStatus
  }, [sendStatus])

  const startHeartbeat = React.useCallback(() => {
    if (
      !focusedRef.current ||
      !hasDraftRef.current ||
      !supported ||
      document.visibilityState !== "visible"
    )
      return
    if (typing) {
      if (!conversationId || !document.hasFocus()) return
      sending.current = true
      void typing.start(conversationId, "正在输入").catch(() => {})
      return
    }
    stopHeartbeat()
    sendStatusRef.current()
    heartbeatRef.current = window.setInterval(
      () => sendStatusRef.current(),
      STATUS_HEARTBEAT_MS
    )
  }, [conversationId, stopHeartbeat, supported, typing])

  React.useEffect(() => {
    focusedRef.current = false
    hasDraftRef.current = false
    stopHeartbeat()
  }, [conversationId, stopHeartbeat, supported])

  React.useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") startHeartbeat()
      else stopHeartbeat()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    if (typing) {
      window.addEventListener("focus", startHeartbeat)
      window.addEventListener("blur", stopHeartbeat)
    }
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange)
      window.removeEventListener("focus", startHeartbeat)
      window.removeEventListener("blur", stopHeartbeat)
    }
  }, [startHeartbeat, stopHeartbeat, typing])

  React.useEffect(() => {
    if (typing) return
    if (!ready) {
      statusStore.replace({})
      expiryTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      expiryTimersRef.current.clear()
      stopHeartbeat()
    } else if (focusedRef.current) startHeartbeat()
  }, [ready, startHeartbeat, statusStore, stopHeartbeat, typing])

  React.useEffect(
    () => () => {
      stopHeartbeat()
      expiryTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      expiryTimersRef.current.clear()
    },
    [stopHeartbeat]
  )

  return {
    status:
      supported && (typing || ready)
        ? statuses[conversationId]?.status
        : undefined,
    onFocus: React.useCallback(() => {
      focusedRef.current = true
      startHeartbeat()
    }, [startHeartbeat]),
    onBlur: React.useCallback(() => {
      focusedRef.current = false
      stopHeartbeat()
    }, [stopHeartbeat]),
    onDraftChange: React.useCallback(
      (draft: string) => {
        const hasDraft = draft.trim().length > 0
        if (hasDraftRef.current === hasDraft) return
        hasDraftRef.current = hasDraft
        if (hasDraft) startHeartbeat()
        else stopHeartbeat()
      },
      [startHeartbeat, stopHeartbeat]
    ),
  }
}
