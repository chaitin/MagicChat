import * as React from "react"
import { useSdk } from "@/sdk/context"

import {
  emptyConversationDraft,
  conversationDraftMaxAgeMs,
  normalizeConversationDraft,
  isConversationDraftEmpty,
  readConversationDrafts,
  writeConversationDrafts,
  type ConversationDraftContent,
  type ConversationDrafts,
} from "@/lib/conversation-drafts"

const conversationDraftPersistDelayMs = 1000

type ConversationDraftUpdater = (
  draft: ConversationDraftContent
) => ConversationDraftContent

export function useConversationDrafts(userId: string, activeId = "") {
  const client = useSdk()?.client
  const [drafts, setDrafts] = React.useState<ConversationDrafts>(() =>
    readConversationDrafts(userId)
  )
  const draftsRef = React.useRef(drafts)
  const dirtyRef = React.useRef(false)
  const persistTimerRef = React.useRef<number | null>(null)
  const changed = React.useRef(new Set<string>())
  const edits = React.useRef(new Set<string>())
  // 页面退出时 Worker 未必完成写入。列表快照同步保存，清空操作另记到 SDK 确认。
  const syncDraft = React.useCallback(
    (id: string) => {
      if (!client) return
      const value = draftsRef.current[id]
      const key = "dianbao:draft-clear:" + userId + ":" + id
      try {
        if (value) localStorage.removeItem(key)
        else localStorage.setItem(key, "1")
      } catch {
        /* 浏览器禁用同步存储时仍使用 SDK。 */
      }
      const operation = value
        ? client.drafts.save(id, value)
        : client.drafts.clear(id)
      void operation
        .then(() => {
          if (!value && !draftsRef.current[id]) localStorage.removeItem(key)
        })
        .catch(() => {
          changed.current.add(id)
        })
    },
    [client, userId]
  )

  React.useEffect(() => {
    if (!client || !activeId || edits.current.has(activeId)) return
    let active = true
    const local = draftsRef.current[activeId]
    void client.drafts
      .get(activeId)
      .then((raw) => {
        if (!active || edits.current.has(activeId)) return
        let cleared = false
        try {
          cleared = !!localStorage.getItem(
            "dianbao:draft-clear:" + userId + ":" + activeId
          )
        } catch {
          /* 只读 SDK */
        }
        const stored = normalizeConversationDraft(raw)
        if (
          cleared ||
          (local && (!stored || local.updatedAt > stored.updatedAt))
        ) {
          syncDraft(activeId)
        } else if (
          stored &&
          Date.now() - stored.updatedAt <= conversationDraftMaxAgeMs &&
          (!local || stored.updatedAt > local.updatedAt)
        ) {
          draftsRef.current = { ...draftsRef.current, [activeId]: stored }
          setDrafts(draftsRef.current)
          writeConversationDrafts(userId, draftsRef.current)
        }
      })
      .catch(() => {
        /* 保留现有列表快照。 */
      })
    return () => {
      active = false
    }
  }, [activeId, client, syncDraft, userId])

  const flushDrafts = React.useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
    }

    for (const id of changed.current) syncDraft(id)
    changed.current.clear()
    if (!dirtyRef.current) {
      return
    }

    if (writeConversationDrafts(userId, draftsRef.current)) {
      dirtyRef.current = false
    }
  }, [userId, syncDraft])

  const scheduleDraftPersist = React.useCallback(
    (id: string) => {
      edits.current.add(id)
      changed.current.add(id)
      dirtyRef.current = true

      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current)
      }

      persistTimerRef.current = window.setTimeout(() => {
        persistTimerRef.current = null
        flushDrafts()
      }, conversationDraftPersistDelayMs)
    },
    [flushDrafts]
  )

  const updateConversationDraft = React.useCallback(
    (conversationId: string, update: ConversationDraftUpdater) => {
      if (!conversationId) {
        return
      }

      const currentDraft =
        draftsRef.current[conversationId] ?? emptyConversationDraft
      const updatedContent = update({
        mentions: currentDraft.mentions,
        replyTarget: currentDraft.replyTarget,
        text: currentDraft.text,
      })
      const nextDrafts = { ...draftsRef.current }

      if (isConversationDraftEmpty(updatedContent)) {
        if (!(conversationId in nextDrafts)) {
          return
        }

        delete nextDrafts[conversationId]
      } else {
        nextDrafts[conversationId] = {
          ...updatedContent,
          updatedAt: Date.now(),
        }
      }

      draftsRef.current = nextDrafts
      setDrafts(nextDrafts)
      scheduleDraftPersist(conversationId)
    },
    [scheduleDraftPersist]
  )

  const clearConversationDraft = React.useCallback(
    (conversationId: string) => {
      if (!conversationId || !(conversationId in draftsRef.current)) {
        return
      }

      const nextDrafts = { ...draftsRef.current }
      delete nextDrafts[conversationId]
      draftsRef.current = nextDrafts
      setDrafts(nextDrafts)
      scheduleDraftPersist(conversationId)
    },
    [scheduleDraftPersist]
  )

  React.useEffect(() => {
    function handlePageHide() {
      flushDrafts()
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") {
        flushDrafts()
      }
    }

    window.addEventListener("pagehide", handlePageHide)
    document.addEventListener("visibilitychange", handleVisibilityChange)

    return () => {
      window.removeEventListener("pagehide", handlePageHide)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      flushDrafts()
    }
  }, [flushDrafts])

  return {
    clearConversationDraft,
    drafts,
    flushDrafts,
    updateConversationDraft,
  }
}
