import * as React from "react"
import type { ConversationDraftMention } from "@/lib/conversation-drafts"
import { createDraftMentionTemplate } from "@/lib/conversation-composer"

export function useComposerDraft({
  conversationId,
  draft,
  draftMentions,
  onDraftChange,
  onDraftPresenceChange,
  onSendMessage,
}: {
  conversationId: string
  draft: string
  draftMentions: ConversationDraftMention[]
  onDraftPresenceChange?: (draft: string) => void
  onDraftChange: (draft: string, mentions: ConversationDraftMention[]) => void
  onSendMessage: (content?: string) => Promise<boolean>
}) {
  const [local, setLocal] = React.useState({
    text: draft,
    mentions: draftMentions,
  })
  const localDraftRef = React.useRef(local)
  const previous = React.useRef({ conversationId, draft, draftMentions })
  const sending = React.useRef<symbol | null>(null)
  React.useLayoutEffect(() => {
    const prev = previous.current
    if (
      prev.conversationId === conversationId &&
      prev.draft === draft &&
      JSON.stringify(prev.draftMentions) === JSON.stringify(draftMentions)
    )
      return
    previous.current = { conversationId, draft, draftMentions }
    const next = { text: draft, mentions: draftMentions }
    localDraftRef.current = next
    setLocal(next)
  }, [conversationId, draft, draftMentions])
  React.useLayoutEffect(
    () => () => {
      sending.current = null
    },
    [conversationId]
  )
  const setLocalDraftContent = React.useCallback(
    (text: string, mentions: ConversationDraftMention[]) => {
      const next = { text, mentions }
      localDraftRef.current = next
      setLocal(next)
      // 同步进入 SDK，关页时不依赖 React 的卸载顺序或另一个防抖定时器。
      onDraftChange(text, mentions)
      onDraftPresenceChange?.(text)
    },
    [onDraftChange, onDraftPresenceChange]
  )
  async function submitDraft(onSubmit: () => void) {
    const submitted = localDraftRef.current
    if (!submitted.text.trim() || sending.current) return
    const token = Symbol()
    sending.current = token
    const empty = { text: "", mentions: [] as ConversationDraftMention[] }
    localDraftRef.current = empty
    setLocal(empty)
    onSubmit()
    let accepted = false
    try {
      accepted = await onSendMessage(
        createDraftMentionTemplate(submitted.text, submitted.mentions)
      )
    } finally {
      if (sending.current === token) {
        sending.current = null
        // 未通过提交前检查时 SDK 没有状态变化，只还原本控件。合并和清除都由会话发布。
        if (!accepted && localDraftRef.current === empty) {
          localDraftRef.current = submitted
          setLocal(submitted)
        }
      }
    }
  }
  return {
    localDraft: local.text,
    localDraftMentions: local.mentions,
    localDraftRef,
    setLocalDraftContent,
    submitDraft,
  }
}
