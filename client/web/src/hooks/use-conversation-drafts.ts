import * as React from "react"
import { toast } from "sonner"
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

export function useConversationDrafts(userId: string) {
  const client = useSdk()?.client
  const [drafts, setDrafts] = React.useState<ConversationDrafts>({})
  const draftsRef = React.useRef(drafts)
  const persistTimerRef = React.useRef<number | null>(null)
  const changed = React.useRef(new Set<string>())
  const edits = React.useRef(new Set<string>())
  const pending = React.useRef(new Map<string, Promise<void>>())
  const clearPrefix = "magicchat:draft-clear:" + userId + ":"

  const syncDraft = React.useCallback(
    (id: string) => {
      if (!client) return
      const value = draftsRef.current[id]
      const write = () =>
        value ? client.drafts.save(id, value) : client.drafts.clear(id)
      const previous = pending.current.get(id)
      const operation = previous ? previous.then(write, write) : write()
      pending.current.set(id, operation)
      void operation.then(
        () => {
          if (pending.current.get(id) !== operation) return
          pending.current.delete(id)
          if (changed.current.has(id)) return
          // 只清理已由 SDK 确认的迁移或退出恢复记录。
          const backup = readConversationDrafts(userId)
          if (
            backup[id] &&
            (!value || backup[id].updatedAt <= value.updatedAt)
          ) {
            delete backup[id]
            writeConversationDrafts(userId, backup)
          }
          try {
            localStorage.removeItem(clearPrefix + id)
          } catch {
            /* 禁用了浏览器存储 */
          }
        },
        () => {
          if (pending.current.get(id) !== operation) return
          pending.current.delete(id)
          changed.current.add(id)
        }
      )
    },
    [client, userId, clearPrefix]
  )

  React.useEffect(() => {
    if (!client) return
    let active = true
    void client.drafts
      .list()
      .then((rows) => {
        if (!active) return
        const legacy = readConversationDrafts(userId)
        const next = { ...draftsRef.current }
        const migrate = new Set<string>()
        for (const id of new Set([
          ...Object.keys(rows),
          ...Object.keys(legacy),
        ])) {
          if (edits.current.has(id)) continue
          let cleared = false
          try {
            cleared = !!localStorage.getItem(clearPrefix + id)
          } catch {
            /* 只读 SDK */
          }
          const stored = normalizeConversationDraft(rows[id])
          const local = legacy[id]
          if (cleared) migrate.add(id)
          else if (local && (!stored || local.updatedAt > stored.updatedAt)) {
            next[id] = local
            migrate.add(id)
          } else {
            if (local) delete legacy[id]
            if (
              stored &&
              Date.now() - stored.updatedAt <= conversationDraftMaxAgeMs
            )
              next[id] = stored
            else if (stored) migrate.add(id)
          }
        }
        writeConversationDrafts(userId, legacy)
        draftsRef.current = next
        setDrafts(next)
        for (const id of migrate) syncDraft(id)
      })
      .catch(() => {
        if (active) toast.error("读取草稿失败，请刷新重试")
      })
    return () => {
      active = false
    }
  }, [client, clearPrefix, syncDraft, userId])

  const flushDrafts = React.useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
    }
    for (const id of changed.current) syncDraft(id)
    changed.current.clear()
  }, [syncDraft])

  const scheduleDraftPersist = React.useCallback(
    (id: string) => {
      edits.current.add(id)
      changed.current.add(id)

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
      // 页面退出时 Worker 可能还没写完，只暂存未确认项而非整份列表。
      if (!pending.current.size) return
      const backup = readConversationDrafts(userId)
      for (const id of pending.current.keys()) {
        const value = draftsRef.current[id]
        if (value) backup[id] = value
        else delete backup[id]
        try {
          if (value) localStorage.removeItem(clearPrefix + id)
          else localStorage.setItem(clearPrefix + id, "1")
        } catch {
          /* 仍由 SDK 尝试提交 */
        }
      }
      writeConversationDrafts(userId, backup)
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
      handlePageHide()
    }
  }, [flushDrafts, clearPrefix, userId])

  return {
    clearConversationDraft,
    drafts,
    flushDrafts,
    updateConversationDraft,
  }
}
