import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react"
import type { ReadMessage, ReadRoom } from "../../../shared/sdk-chat"
import type {
  ChatTarget,
  ChatDraft,
  DraftProjection,
  WriteBridge,
  OutgoingRow,
} from "../../../shared/sdk-compose"
import { Button } from "@/components/ui/button"
import { MessageComposer } from "./components/message-composer"
import { RichTools } from "./sdk-message-tools"
import { Attachment } from "./sdk-attachment"
import { MediaSend } from "./sdk-media-send"
import { StickerPicker, StickerImage } from "./sdk-conversation-tools"
import { StickerUploadDialog } from "./sticker-upload-dialog"
import {
  insertDraftMention,
  syncDraftMentions,
  type MentionCandidate,
} from "./conversation-mentions"
import type { MentionChoice } from "../../../shared/sdk-compose"
import { encodeMentions, messageLengthError } from "../../../shared/message-mentions"

export function PendingBubble({
  row,
  writer,
  target,
}: {
  row: OutgoingRow
  writer: WriteBridge
  target: ChatTarget
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function retry() {
    if (busy) return
    setBusy(true)
    try {
      const result = await writer.retry({
        ...target,
        localId: row.localId,
        clientMessageId: row.clientMessageId,
      })
      if (!result.ok) setError(result.error.message)
    } catch {
      setError("未确认重试结果，请先检查消息状态")
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="flex flex-col items-end gap-1" data-delivery={row.status}>
      <div
        className={
          row.stickerId
            ? "max-w-[85%]"
            : "max-w-[85%] rounded-2xl rounded-tr-sm bg-primary/10 px-4 py-2.5 text-sm break-words whitespace-pre-wrap select-text"
        }
      >
        {row.stickerId && window.desktop?.chatTools ? (
          <StickerImage target={target} id={row.stickerId} />
        ) : (
          row.text
        )}
        {row.media && <Attachment key={row.media.key} item={row.media} scope={target} />}
      </div>
      {row.status === "failed" ? (
        <div className="flex items-center gap-2 text-xs text-destructive">
          {error || row.reason || "发送失败"}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void retry()}>
            重试发送
          </Button>
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">
          {row.status === "retrying" ? "等待重试" : "待发送"}
        </span>
      )}
    </li>
  )
}

export type SdkComposerHandle = {
  reply: (id: string) => void
  focus: () => void
  mention: (member: MentionChoice) => void
}
export function SdkComposer({
  theme,
  candidates,
  assistantName,
  room,
  writer,
  target,
  draft,
  messages,
  historyQuote,
  onAccepted,
  ref,
}: {
  theme: "light" | "dark"
  candidates: MentionCandidate[]
  assistantName?: string
  room: ReadRoom
  writer: WriteBridge
  target: ChatTarget
  draft: DraftProjection
  messages: ReadMessage[]
  historyQuote?: Pick<ReadMessage, "id" | "author" | "text">
  onAccepted: () => void
  ref: Ref<SdkComposerHandle>
}) {
  const [value, setValue] = useState(draft.content)
  const [error, setError] = useState("")
  const [closingReview, setClosingReview] = useState(false)
  const sequence = useRef(draft.editSeq)
  const receipt = useRef<ReturnType<WriteBridge["edit"]> | null>(null)
  const flight = useRef<number | null>(null)
  const [following, setFollowing] = useState<{ seq: number; content: ChatDraft }>()
  const [accepting, setAccepting] = useState(false)
  const lengthError = messageLengthError(encodeMentions(value.text, value.mentions))
  const textArea = useRef<HTMLTextAreaElement>(null)
  const [rich, setRich] = useState<"chart" | "choice">()
  const [upload, setUpload] = useState<{ file: File; owner: ChatTarget }>()
  function typing(active: boolean) {
    if (room.kind === "direct" || room.kind === "app")
      void window.desktop?.chatTools?.typing({ ...target, active }).catch(() => {})
  }
  useLayoutEffect(() => {
    // 较慢的 IPC 回显不能覆盖控件内已经发出的下一次编辑。
    if (draft.editSeq < sequence.current) return
    setValue(draft.content)
    receipt.current = null
  }, [draft])
  useEffect(() => {
    const flush = () => {
      void writer.flush(target).catch(() => {})
    }
    window.addEventListener("blur", flush)
    return () => window.removeEventListener("blur", flush)
  }, [target, writer])
  function edit(content: ChatDraft) {
    setFollowing(undefined)
    setError("")
    setValue(content)
    const editSeq = ++sequence.current
    const ack = writer.edit({ ...target, editSeq, content }).catch(() => ({
      ok: false as const,
      error: { code: "bridge", message: "未确认草稿保存，请先核对输入" },
    }))
    receipt.current = ack
    void ack.then((result) => {
      if (!result.ok && sequence.current === editSeq) {
        setFollowing(undefined)
        setError(result.error.message)
      }
    })
  }
  useImperativeHandle(ref, () => ({
    focus,
    mention(member) {
      pick(
        member,
        textArea.current?.selectionStart ?? value.text.length,
        textArea.current?.selectionEnd ?? value.text.length,
      )
    },
    reply(id) {
      if (draft.loading || draft.preserveText || draft.review) return
      edit({ ...value, replyTarget: { id } })
      focus()
    },
  }))
  function focus(cursor?: number) {
    requestAnimationFrame(() => {
      textArea.current?.focus({ preventScroll: true })
      if (cursor != null) textArea.current?.setSelectionRange(cursor, cursor)
    })
  }
  function pick(member: MentionChoice, start: number, end: number) {
    if (draft.review || draft.loading || draft.preserveText) return
    const inserted = insertDraftMention(value.text, value.mentions, member, start, end)
    edit({ ...value, text: inserted.value, mentions: inserted.mentions })
    focus(inserted.cursor)
  }
  function change(text: string) {
    if (draft.review || draft.loading || draft.preserveText) return
    typing(!!text.trim())
    edit({ ...value, text, mentions: syncDraftMentions(value.mentions, value.text, text) })
  }
  function insert(value: string) {
    const node = textArea.current
    if (!node) return
    const pos = node.selectionStart
    change(node.value.slice(0, pos) + value + node.value.slice(node.selectionEnd))
    focus(pos + value.length)
  }
  // 只记住明确按下发送的下一句。待本地受理及该次编辑的回显都到达，再用新快照提交。
  useLayoutEffect(() => {
    if (!following || accepting || flight.current !== null || draft.submitting) return
    if (draft.editSeq < following.seq && !draft.review && !draft.loading) return
    setFollowing(undefined)
    if (
      draft.loading ||
      draft.review ||
      draft.warning ||
      sequence.current !== following.seq ||
      draft.editSeq !== following.seq ||
      draft.content.text !== following.content.text ||
      draft.content.markdown !== following.content.markdown ||
      draft.content.replyTarget?.id !== following.content.replyTarget?.id ||
      encodeMentions(draft.content.text, draft.content.mentions) !==
        encodeMentions(following.content.text, following.content.mentions)
    ) {
      setError("草稿已变化，请核对后发送")
      return
    }
    void submit()
  }, [following, accepting, draft])
  async function submit() {
    if (draft.loading || draft.review || draft.preserveText || !value.text.trim() || lengthError)
      return
    const editSeq = sequence.current
    if (flight.current !== null || draft.submitting) {
      if (flight.current !== null && editSeq > flight.current)
        setFollowing({ seq: editSeq, content: value })
      else if (flight.current !== editSeq) setError("上一条仍在受理，请稍后确认发送")
      return
    }
    flight.current = editSeq
    setAccepting(true)
    let accepted = false
    typing(false)
    setError("")
    try {
      const ack = receipt.current && (await receipt.current)
      if (ack && !ack.ok) {
        setError(ack.error.message)
        return
      }
      if (sequence.current !== editSeq) {
        setError("输入已变化，请重新确认发送")
        return
      }
      const result = await writer.submit({
        ...target,
        editSeq,
        snapshotId: ack ? ack.data : draft.snapshotId,
      })
      if (!result.ok) setError(result.error.message)
      else {
        accepted = true
        onAccepted()
      }
    } catch {
      setError("未收到受理结果，请先核对记录，不要重复发送")
    } finally {
      if (!accepted) setFollowing(undefined)
      flight.current = null
      setAccepting(false)
    }
  }
  async function resolve(restore: boolean) {
    if (!draft.review || closingReview) return
    setClosingReview(true)
    try {
      const result = await writer.resolve({ ...target, reviewId: draft.review.id, restore })
      setError(result.ok ? "" : result.error.message)
    } catch {
      setError("核对结果未保存，请重试")
    } finally {
      setClosingReview(false)
    }
  }
  const quoted =
    value.replyTarget &&
    (messages.find((m) => m.id === value.replyTarget?.id) ??
      (historyQuote?.id === value.replyTarget.id ? historyQuote : undefined))
  return (
    <>
      {following && (
        <p role="status" className="text-xs text-muted-foreground">
          上一条受理后发送，继续编辑可取消
        </p>
      )}
      {(error || lengthError || draft.warning) && (
        <p role="alert" className="text-xs text-destructive">
          {error || lengthError || draft.warning}
        </p>
      )}
      {draft.review ? (
        <section className="grid gap-2 p-4 text-sm" role="status">
          <p>发送结果未确认。请先检查待发和聊天记录，不要重复发送。</p>
          <p className="truncate text-muted-foreground">{draft.review.text}</p>
          <div className="flex gap-2">
            {draft.review.kind === "text" && (
              <Button variant="outline" disabled={closingReview} onClick={() => void resolve(true)}>
                恢复原文到输入框
              </Button>
            )}
            <Button disabled={closingReview} onClick={() => void resolve(false)}>
              已核对，保留后续输入
            </Button>
          </div>
        </section>
      ) : null}
      <MediaSend
        onAccepted={onAccepted}
        onInsertTranscript={(text) => {
          const node = textArea.current
          if (!node || node.disabled || draft.review || draft.submitting || !text.trim())
            return false
          if (node.value.length + text.length > node.maxLength) {
            setError("转录文字加上草稿超过输入上限，请缩短草稿后再试")
            return false
          }
          const cursor = node.selectionEnd
          change(node.value.slice(0, cursor) + text + node.value.slice(cursor))
          focus(cursor + text.length)
          return true
        }}
        theme={theme}
        candidates={candidates}
        clearReply={() => edit({ ...value, replyTarget: null })}
        target={target}
        room={room.title}
        api={window.desktop!.sdkMedia!}
        draft={draft}
      >
        {(media) =>
          !draft.review && (
            <MessageComposer
              {...media}
              composerRef={textArea}
              draft={value.text}
              mentionCandidates={candidates}
              targetId={target.targetId}
              resolvedTheme={theme}
              disabled={draft.loading || draft.preserveText}
              sending={!!lengthError || !!following || (draft.submitting && !accepting)}
              replyTarget={
                value.replyTarget
                  ? {
                      id: value.replyTarget.id,
                      author: quoted?.author ?? "引用消息",
                      summary: quoted?.text ?? "先前选择的消息",
                    }
                  : null
              }
              mentionLabelResolver={({ id }) => candidates.find((m) => m.id === id)?.label}
              builtinAssistantName={assistantName}
              markdownMode={value.markdown}
              onCancelReply={() => {
                edit({ ...value, replyTarget: null })
                focus()
              }}
              onDraftBlur={() => typing(false)}
              onDraftFocus={() => typing(!!value.text.trim())}
              onDraftChange={change}
              onInsertMention={pick}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                  e.preventDefault()
                  if (!e.repeat) void submit()
                }
              }}
              onMarkdownChange={(markdown) => {
                edit({ ...value, markdown })
                focus()
              }}
              onRestoreFocus={() => focus()}
              onInsertExpression={insert}
              onSelectChoice={() => setRich("choice")}
              onSelectChart={() => setRich("chart")}
              onSend={() => void submit()}
              expressionPanel={(emoji, close) => (
                <StickerPicker
                  target={target}
                  draft={draft}
                  onClose={close}
                  onUpload={(file) => setUpload({ file, owner: target })}
                  onAccepted={onAccepted}
                >
                  {emoji}
                </StickerPicker>
              )}
            />
          )
        }
      </MediaSend>
      {upload &&
        upload.owner.targetId === target.targetId &&
        upload.owner.requestId === target.requestId && (
          <StickerUploadDialog
            file={upload.file}
            target={upload.owner}
            onClose={() => {
              setUpload(undefined)
              focus()
            }}
          />
        )}
      {rich && !draft.review && (
        <RichTools
          onAccepted={onAccepted}
          writer={writer}
          target={target}
          room={room}
          draft={draft}
          panel={rich}
          onClose={() => {
            setRich(undefined)
            focus()
          }}
        />
      )}
    </>
  )
}
