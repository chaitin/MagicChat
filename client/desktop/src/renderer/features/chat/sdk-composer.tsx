import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react"
import type { ReadMessage, ReadPage, ReadRoom } from "../../../shared/sdk-chat"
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

// 只在已确认的最后一条确实进入可见区域时上报。Main 再次检查焦点、权限、缺口及最新水位。
export function useVisibleRead(
  area: RefObject<HTMLDivElement | null>,
  target: ChatTarget,
  room: ReadRoom,
  page: ReadPage | undefined,
  latest: boolean,
) {
  const tail = page?.messages.at(-1)
  useEffect(() => {
    const writer = window.desktop?.writer
    const node = area.current?.querySelector("[data-latest-confirmed]")
    if (
      !latest ||
      !writer ||
      !room.canRead ||
      !node ||
      !tail ||
      page?.gap ||
      page?.after ||
      tail.seq !== room.lastSeq ||
      tail.seq <= room.lastRead
    )
      return
    let visible = false,
      inFlight = false,
      recheck = false,
      closed = false
    const report = () => {
      if (
        closed ||
        !visible ||
        !node.isConnected ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      )
        return
      if (inFlight) {
        recheck = true
        return
      }
      inFlight = true
      void writer
        .read({ ...target, seq: tail.seq })
        .catch(() => {})
        .finally(() => {
          inFlight = false
          if (recheck) {
            recheck = false
            report()
          }
        })
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting && entry.intersectionRect.height > 0
        report()
      },
      { root: area.current },
    )
    observer.observe(node)
    // 渲染页可能先于原生窗口收到 focus。原生焦点交还后只重新检查仍在视区的同一条消息。
    const stop = writer.onForeground(report)
    window.addEventListener("focus", report)
    document.addEventListener("visibilitychange", report)
    return () => {
      closed = true
      stop()
      observer.disconnect()
      window.removeEventListener("focus", report)
      document.removeEventListener("visibilitychange", report)
    }
  }, [
    target,
    area,
    latest,
    room.canRead,
    room.lastSeq,
    room.lastRead,
    tail?.seq,
    page?.gap,
    page?.after,
  ])
}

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
          {error || "发送失败"}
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
  const flight = useRef(false)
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
    setError("")
    setValue(content)
    const editSeq = ++sequence.current
    const ack = writer.edit({ ...target, editSeq, content }).catch(() => ({
      ok: false as const,
      error: { code: "bridge", message: "未确认草稿保存，请先核对输入" },
    }))
    receipt.current = ack
    void ack.then((result) => {
      if (!result.ok && sequence.current === editSeq) setError(result.error.message)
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
  async function submit() {
    if (flight.current || draft.submitting || draft.loading || draft.review || !value.text.trim())
      return
    flight.current = true
    typing(false)
    setError("")
    const editSeq = sequence.current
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
      else onAccepted()
    } catch {
      setError("未收到受理结果，请先核对记录，不要重复发送")
    } finally {
      flight.current = false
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
      {(error || draft.warning) && (
        <p role="alert" className="text-xs text-destructive">
          {error || draft.warning}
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
              sending={draft.submitting}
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
