import type { SDKClient, DraftState, DraftSubmission } from "@/adapters/sdk/contracts"
import { createDraftMentionTemplate, type DraftMention } from "@/features/conversation/composer/mention-draft"

export type TextClient = { drafts: Pick<SDKClient["drafts"], "bind"> }
type ReviewKind = DraftSubmission["kind"]
const reviewWarning = "发送结果未确认。请核对本地队列和会话记录，不要重新发送。"
type Draft = { value: string; mentions?: DraftMention[] }
export type TextState = Draft & {
  phase: "loading" | "ready" | "sending" | "review" | "unavailable"
  sendingText?: boolean
  following?: Draft
  review?: ReviewKind
  warning?: string
}

function readDraft(draft: Record<string, unknown> | null): Draft {
  if (draft && typeof draft.text !== "string") throw Error("invalid_draft")
  const value = typeof draft?.text === "string" ? draft.text : ""
  const mentions = Array.isArray(draft?.mentions)
    ? draft.mentions.filter(
        (m): m is DraftMention =>
          m &&
          typeof m.id === "string" &&
          typeof m.label === "string" &&
          ["all", "app", "user"].includes(m.targetType) &&
          Number.isInteger(m.start) &&
          Number.isInteger(m.end) &&
          m.start >= 0 &&
          m.end <= value.length &&
          value.slice(m.start, m.end) === "@" + m.label,
      )
    : []
  return { value, ...(mentions.length ? { mentions } : {}) }
}

function project({ body, submittingDraft, pendingReview, error }: DraftState): TextState {
  const input = readDraft(body)
  if (pendingReview)
    return {
      ...readDraft(pendingReview.body),
      phase: "review",
      review: pendingReview.kind,
      following: pendingReview.kind === "text" && input.value ? input : undefined,
      warning: reviewWarning + (error ? "后续输入未保存。" : ""),
    }
  const warning =
    error === "draft_changed"
      ? "草稿已变化，请核对后再发送。"
      : error
        ? "草稿未保存，请检查本机存储。"
        : undefined
  return submittingDraft
    ? { ...input, phase: "sending", sendingText: submittingDraft.kind === "text", warning }
    : { ...input, phase: "ready", warning }
}

// SDK 持有编辑、提交和核对状态。每个页面只跟踪当前控件是否需要重新装入另一页的编辑。
export function createTextSession(
  client: TextClient,
  id: string,
  publish: (state: TextState, replaced: boolean) => void,
) {
  const editor = client.drafts.bind(id, { delayMs: 300 })
  let closed = false
  let view: TextState = { value: "", phase: "loading" }
  let previous: DraftState | undefined
  function show(next: TextState, replaced = false) {
    if (!closed) {
      view = next
      publish(next, replaced)
    }
  }
  function unavailable() {
    show({ value: "", phase: "unavailable", warning: "无法读取草稿，请重新打开会话。" })
  }
  function render(state: DraftState, own: boolean) {
    if (closed || state.loading) return
    const changed = previous && previous.body !== state.body
    if (
      previous &&
      !changed &&
      previous.submittingDraft === state.submittingDraft &&
      previous.pendingReview === state.pendingReview &&
      previous.error === state.error
    )
      return
    previous = state
    try {
      show(project(state), !!changed && !own)
    } catch {
      unavailable()
    }
  }
  if (editor.current().submittingDraft) render(editor.current(), false)
  const ready = editor.ready.then(() => {
    if (!closed) editor.watch(render)
  }).catch(unavailable)
  async function submit(run: () => Promise<unknown>) {
    if (closed || view.phase !== "ready") return false
    try {
      await run()
      return true
    } catch {
      if (!closed && view.phase === "ready" && !view.warning)
        show({ ...view, warning: "消息未受理，已保留输入。" })
      return false
    }
  }
  return {
    ready,
    current: () => view,
    edit(value: string, mentions?: DraftMention[]) {
      if (closed || !(view.phase === "ready" || view.sendingText)) return
      try {
        editor.update(value ? { text: value, ...(mentions?.length ? { mentions } : {}) } : null)
      } catch {
        show({ ...view, warning: "草稿未保存，请检查本机存储。" })
      }
    },
    send(replyToMessageId?: string, template?: string) {
      return submit(() =>
        editor.send(
          editor.current(),
          (body) => {
            const { value, mentions } = readDraft(body)
            const content = createDraftMentionTemplate(value, mentions ?? []).trim()
            if (!content || (template !== undefined && template.trim() !== content))
              throw Error("draft_changed")
            return { type: "text", content }
          },
          replyToMessageId,
        ),
      )
    },
    sendOther(kind: Exclude<ReviewKind, "text">, dispatch: () => Promise<void>) {
      return submit(() => editor.sendOther(kind, dispatch))
    },
    async resolveReview(restore: boolean, expected = view) {
      if (closed || expected !== view || !previous?.pendingReview) return
      try {
        await editor.resolveReview(previous.pendingReview, restore)
      } catch {
        if (view === expected) show({ ...view, warning: "核对状态未保存，发送仍已暂停。请检查本机存储。" })
      }
    },
    async flush() {
      if (closed) return
      try {
        await editor.flush()
      } catch {
        /* 保存错误经订阅显示，SDK 保留未落盘内容。 */
      }
    },
    async close() {
      if (closed) return
      closed = true
      await editor.close().catch(() => {})
    },
  }
}
