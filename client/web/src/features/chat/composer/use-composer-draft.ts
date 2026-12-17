import * as React from "react"
import type { ConversationDraftMention } from "@/lib/conversation-drafts"
import { createDraftMentionTemplate } from "@/lib/conversation-composer"

const draftSyncDelayMs = 400

function areDraftMentionsEqual(
  left: ConversationDraftMention[],
  right: ConversationDraftMention[]
) {
  return JSON.stringify(left) === JSON.stringify(right)
}
export function useComposerDraft({
  conversationId,
  draft,
  draftMentions,
  onDraftChange,
  onDraftPresenceChange,
  onDraftBlur,
  onSendMessage,
}: {
  conversationId: string
  draft: string
  draftMentions: ConversationDraftMention[]
  onDraftBlur?: () => void
  onDraftPresenceChange?: (draft: string) => void
  onDraftChange: (draft: string, mentions: ConversationDraftMention[]) => void
  onSendMessage: (content?: string) => Promise<boolean>
}) {
  const [localDraft, setLocalDraft] = React.useState(draft)
  const [localDraftMentions, setLocalDraftMentions] =
    React.useState(draftMentions)
  const localDraftRef = React.useRef({ mentions: draftMentions, text: draft })
  const draftSyncTimerRef = React.useRef<number | null>(null)
  const onDraftChangeRef = React.useRef(onDraftChange)
  const lastEmittedDraftRef = React.useRef<{
    mentions: ConversationDraftMention[]
    text: string
  } | null>(null)
  const externalDraftRef = React.useRef({
    mentions: draftMentions,
    text: draft,
  })
  const previousConversationIdRef = React.useRef(conversationId)
  const sendInFlightRef = React.useRef(false)
  // 上一会话的清理先写回旧草稿，再切换到当前会话的回调。
  React.useEffect(() => {
    onDraftChangeRef.current = onDraftChange
  }, [onDraftChange])
  const cancelScheduledDraftSync = React.useCallback(() => {
    if (draftSyncTimerRef.current !== null) {
      window.clearTimeout(draftSyncTimerRef.current)
      draftSyncTimerRef.current = null
    }
  }, [])

  const flushLocalDraft = React.useCallback(() => {
    cancelScheduledDraftSync()
    const current = localDraftRef.current
    lastEmittedDraftRef.current = current
    onDraftChangeRef.current(current.text, current.mentions)
  }, [cancelScheduledDraftSync])

  const setLocalDraftContent = React.useCallback(
    (text: string, mentions: ConversationDraftMention[]) => {
      localDraftRef.current = { mentions, text }
      setLocalDraft(text)
      setLocalDraftMentions(mentions)
      onDraftPresenceChange?.(text)
      cancelScheduledDraftSync()
      draftSyncTimerRef.current = window.setTimeout(
        flushLocalDraft,
        draftSyncDelayMs
      )
    },
    [cancelScheduledDraftSync, flushLocalDraft, onDraftPresenceChange]
  )
  React.useEffect(() => {
    // Flush the old conversation before adopting the next conversation's draft.
    return flushLocalDraft
  }, [conversationId, flushLocalDraft])

  React.useEffect(() => {
    if (previousConversationIdRef.current === conversationId) return
    previousConversationIdRef.current = conversationId
    cancelScheduledDraftSync()
    const incoming = { mentions: draftMentions, text: draft }
    externalDraftRef.current = incoming
    lastEmittedDraftRef.current = null
    localDraftRef.current = incoming
    setLocalDraft(draft)
    setLocalDraftMentions(draftMentions)
  }, [cancelScheduledDraftSync, conversationId, draft, draftMentions])

  React.useEffect(() => {
    const previous = externalDraftRef.current
    const externallyChanged =
      previous.text !== draft ||
      !areDraftMentionsEqual(previous.mentions, draftMentions)
    if (!externallyChanged) return

    const incoming = { mentions: draftMentions, text: draft }
    externalDraftRef.current = incoming
    const emitted = lastEmittedDraftRef.current
    if (
      emitted &&
      emitted.text === draft &&
      areDraftMentionsEqual(emitted.mentions, draftMentions)
    ) {
      return
    }
    cancelScheduledDraftSync()
    localDraftRef.current = incoming
    setLocalDraft(draft)
    setLocalDraftMentions(draftMentions)
  }, [cancelScheduledDraftSync, draft, draftMentions])

  React.useEffect(() => {
    function handlePageHide() {
      flushLocalDraft()
      onDraftBlur?.()
    }
    window.addEventListener("pagehide", handlePageHide)
    return () => window.removeEventListener("pagehide", handlePageHide)
  }, [flushLocalDraft, onDraftBlur])
  async function submitDraft(onSubmit: () => void) {
    if (!localDraft.trim() || sendInFlightRef.current) return

    const submitted = localDraftRef.current
    const empty = { mentions: [] as ConversationDraftMention[], text: "" }
    sendInFlightRef.current = true
    flushLocalDraft()
    localDraftRef.current = empty
    lastEmittedDraftRef.current = empty
    setLocalDraft("")
    setLocalDraftMentions([])
    onDraftChangeRef.current("", [])
    onSubmit()
    try {
      let accepted = false
      try {
        accepted = await onSendMessage(
          createDraftMentionTemplate(submitted.text, submitted.mentions)
        )
      } catch {
        // The page owns error presentation.
      }
      if (accepted) {
        if (localDraftRef.current !== empty) flushLocalDraft()
        return
      }
      if (previousConversationIdRef.current !== conversationId) return
      const current = localDraftRef.current
      const offset = submitted.text.length + 1
      // 本地受理失败时 SDK 没有副本；保留等待期间输入的下一条及其提及位置。
      const restored = current.text
        ? {
            text: submitted.text + "\n" + current.text,
            mentions: [
              ...submitted.mentions,
              ...current.mentions.map((mention) => ({
                ...mention,
                start: mention.start + offset,
                end: mention.end + offset,
              })),
            ],
          }
        : submitted
      localDraftRef.current = restored
      setLocalDraft(restored.text)
      setLocalDraftMentions(restored.mentions)
      flushLocalDraft()
    } finally {
      sendInFlightRef.current = false
    }
  }
  return {
    localDraft,
    localDraftMentions,
    localDraftRef,
    setLocalDraftContent,
    flushLocalDraft,
    submitDraft,
  }
}
