import * as React from "react"
import { toast } from "sonner"
import type { DraftEditor, DraftSubmission } from "@sdk"
import { useSdk } from "@/sdk/context"
import { sdkError } from "@/sdk/errors"
import {
  emptyConversationDraft,
  conversationDraftMaxAgeMs,
  normalizeConversationDraft,
  isConversationDraftEmpty,
  type ConversationDraftContent,
  type ConversationDrafts,
} from "@/lib/conversation-drafts"

type ConversationDraftUpdater = (
  draft: ConversationDraftContent
) => ConversationDraftContent
function report(error: unknown) {
  const code = (error as { code?: string })?.code
  if (code !== "closed" && code !== "unauthorized" && code !== "cancelled")
    toast.error(sdkError(error), { id: "draft-write" })
}

export function useConversationDrafts() {
  const store = useSdk()?.client.drafts
  const [drafts, setDrafts] = React.useState<ConversationDrafts>({})
  const [reviews, setReviews] = React.useState<
    Record<string, DraftSubmission | undefined>
  >({})
  const editors = React.useRef(
    new Map<
      string,
      { editor: DraftEditor; readers: number; stop: () => void }
    >()
  )
  const changed = React.useRef<Set<string> | null>(null)
  const project = React.useCallback((id: string, body: unknown) => {
    changed.current?.add(id)
    const draft = normalizeConversationDraft(body)
    setDrafts((previous) => {
      if (!draft && !previous[id]) return previous
      const next = { ...previous }
      if (draft) next[id] = draft
      else delete next[id]
      return next
    })
  }, [])
  React.useEffect(() => {
    if (!store) return
    const edits = new Set<string>()
    changed.current = edits
    void store
      .restore(normalizeConversationDraft, conversationDraftMaxAgeMs)
      .then(
        (rows) => {
          if (changed.current !== edits) return
          changed.current = null
          setDrafts((previous) => {
            const next = { ...previous }
            for (const [id, draft] of Object.entries(rows))
              if (!edits.has(id)) next[id] = draft
            return next
          })
        },
        (error) => {
          if (changed.current === edits) report(error)
        }
      )
    return () => {
      changed.current = null
    }
  }, [store])

  const connect = React.useCallback(
    (id: string) => {
      if (!store || !id) return
      const active = editors.current
      const existing = active.get(id)
      if (existing) {
        existing.readers++
        return existing.stop
      }
      const editor = store.bind(id)
      let last: unknown = undefined
      let lastError: string | undefined
      const stop = editor.watch((state) => {
        if (state.error && state.error !== lastError)
          report({ code: state.error })
        lastError = state.error
        if (state.loading && !state.dirty) return
        if (last !== state.body) {
          last = state.body
          project(id, last)
        }
        setReviews((current) =>
          current[id] === state.pendingReview
            ? current
            : { ...current, [id]: state.pendingReview }
        )
      })
      void editor.ready.catch(report)
      function release() {
        const entry = active.get(id)
        if (!entry || entry.editor !== editor || --entry.readers) return
        active.delete(id)
        stop()
        void editor.close().catch(report)
      }
      active.set(id, { editor, readers: 1, stop: release })
      return release
    },
    [store, project]
  )
  const editorFor = React.useCallback(
    (id: string) => editors.current.get(id)?.editor,
    []
  )
  const flushDrafts = React.useCallback(() => {
    void store?.flushAll().catch(report)
  }, [store])
  const updateConversationDraft = React.useCallback(
    (id: string, update: ConversationDraftUpdater) => {
      if (!id) return
      const updatedAt = Date.now()
      const next = (before?: ConversationDraftContent | null) => {
        const content = update(before ?? emptyConversationDraft)
        return isConversationDraftEmpty(content)
          ? null
          : { ...content, updatedAt }
      }
      if (!store) {
        setDrafts((previous) => {
          const value = next(previous[id])
          const result = { ...previous }
          if (value) result[id] = value
          else delete result[id]
          return result
        })
        return
      }
      const editor = editors.current.get(id)?.editor
      try {
        if (editor)
          editor.update(next(normalizeConversationDraft(editor.current().body)))
      } catch (error) {
        report(error)
      }
    },
    [store]
  )
  const clearConversationDraft = React.useCallback(
    (id: string) => {
      const release = editors.current.has(id) ? undefined : connect(id)
      try {
        updateConversationDraft(id, () => emptyConversationDraft)
      } finally {
        release?.()
      }
    },
    [connect, updateConversationDraft]
  )
  return {
    connect,
    editorFor,
    drafts,
    reviews,
    clearConversationDraft,
    flushDrafts,
    updateConversationDraft,
  }
}
export type DraftController = ReturnType<typeof useConversationDrafts>
