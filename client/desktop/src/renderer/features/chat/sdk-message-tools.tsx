import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { AuthResult } from "../../../shared/auth"
import type { SendRichMessageBody } from "../../../shared/account-data"
import type { ChatTarget, DraftProjection, WriteBridge } from "../../../shared/sdk-compose"
import type { ForwardReceipt, SharedCard, VoteView } from "../../../shared/sdk-actions"
import type { ReadRoom, ReadMessage } from "../../../shared/sdk-chat"
import { SendChoiceMessageDialog } from "./send-choice-message-dialog"
import { SendChartMessageDialog } from "./send-chart-message-dialog"
import { MessageReactionPicker } from "./message-reaction-picker"
import { ReactionPeople } from "./sdk-conversation-tools"

export type Tools = {
  writer: WriteBridge
  target: ChatTarget
  room: ReadRoom
  draft?: DraftProjection
  messages: ReadMessage[]
  rooms: ReadRoom[]
}
async function result<T>(task: Promise<AuthResult<T>>) {
  const reply = await task.catch(() => {
    throw Error("没有收到操作回执，请先核对记录")
  })
  if (!reply.ok) throw Error(reply.error.message)
  return reply.data
}
function useAction() {
  const { showToast } = useAnimatedToast()
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function perform(work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setPending(true)
    try {
      await work()
    } catch (error) {
      if (mounted.current)
        showToast({ status: "error", title: error instanceof Error ? error.message : "操作未完成" })
    } finally {
      lock.current = false
      if (mounted.current) setPending(false)
    }
  }
  return { pending, perform, showToast }
}

export function RichTools({
  panel,
  onAccepted,
  onClose,
  writer,
  target,
  room,
  draft,
}: Pick<Tools, "writer" | "target" | "room"> & {
  draft: DraftProjection
  panel: "chart" | "choice" | "cards"
  onAccepted: () => void
  onClose: () => void
}) {
  const [cards, setCards] = useState<SharedCard[]>([])
  useEffect(() => {
    if (panel !== "cards") return
    let live = true
    void result(writer.cards(target))
      .then((value) => {
        if (live) setCards(value)
      })
      .catch(() => {
        if (live) setCards([])
      })
    return () => {
      live = false
    }
  }, [panel, writer, target])
  const { perform, pending } = useAction()
  const disabled = draft.loading || draft.submitting || !!draft.review || pending
  const onOpenChange = (open: boolean) => {
    if (!open) onClose()
  }
  async function onSend(body: SendRichMessageBody) {
    await result(writer.rich({ ...target, body, snapshotId: draft.snapshotId }))
    onAccepted()
  }
  const props = { open: true, onOpenChange, onSend, conversationName: room.title }
  return (
    <>
      {panel === "choice" && <SendChoiceMessageDialog {...props} />}
      {panel === "chart" && <SendChartMessageDialog {...props} />}
      <Dialog open={panel === "cards"} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>发送名片</DialogTitle>
            <DialogDescription>
              选择一张名片发送到「{room.title}」，不会清空文字草稿。
            </DialogDescription>
          </DialogHeader>
          <div className="grid max-h-72 gap-2 overflow-y-auto">
            {cards.map((card) => (
              <Button
                key={card.entityType + card.entityId}
                variant="outline"
                disabled={disabled}
                onClick={() =>
                  void perform(async () => {
                    await onSend({
                      type: "entity_card",
                      entityId: card.entityId,
                      entityType: card.entityType,
                    })
                    onClose()
                  })
                }
              >
                {card.name}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Confirm({
  label,
  description,
  children,
  onConfirm,
}: {
  label: string
  description: string
  children?: ReactNode
  onConfirm: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const { pending, perform } = useAction()
  return (
    <>
      <button
        type="button"
        className="hover:text-foreground hover:underline"
        onClick={() => setOpen(true)}
      >
        {children ?? label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              disabled={pending}
              onClick={() =>
                void perform(async () => {
                  setOpen(false)
                  await onConfirm()
                })
              }
            >
              确认{label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
export function TopicControl({ tools }: { tools: Tools }) {
  const { writer, target, room } = tools
  const { showToast } = useAnimatedToast()
  if (room.kind !== "topic" || room.canRead) return null
  return (
    <div className="text-sm text-muted-foreground">
      <Confirm
        label="参与话题"
        description="参与后才可在该话题发送消息。"
        onConfirm={async () => {
          const reply = await result(writer.topic({ ...target, action: "participate" }))
          showToast({
            status: "success",
            title: reply.syncPending ? "操作已确认，正在同步话题" : "已参与话题",
          })
        }}
      />
    </div>
  )
}

function Forward({
  tools,
  source,
  onClose,
}: {
  tools: Tools
  source: ReadMessage
  onClose: () => void
}) {
  const { writer, target, rooms, messages } = tools
  const [selected, setSelected] = useState([source.id]),
    [targets, setTargets] = useState<string[]>([])
  const [merged, setMerged] = useState(false)
  const [receipt, setReceipt] = useState<ForwardReceipt>()
  const [error, setError] = useState("")
  const { perform, pending, showToast } = useAction()
  const available = messages.filter((m) => m.details?.canForward)
  const destinations = rooms.filter((r) => r.canSend && r.id !== target.conversationId)
  const toggle = (values: string[], id: string) =>
    values.includes(id) ? values.filter((v) => v !== id) : [...values, id]
  const invalid =
    selected.some((id) => !available.some((m) => m.id === id)) ||
    targets.some((id) => !destinations.some((r) => r.id === id))
  async function send() {
    try {
      const reply = await result(
        writer.forward(
          receipt?.retryId
            ? { ...target, retryId: receipt.retryId }
            : {
                ...target,
                plan: {
                  mode: merged ? "merged" : "separate",
                  messageIds: available.filter((m) => selected.includes(m.id)).map((m) => m.id),
                  targetConversationIds: targets,
                },
              },
        ),
      )
      if (reply.failed.length) {
        setTargets(reply.failed)
        setReceipt(reply)
        return
      }
      showToast({
        status: "success",
        title:
          reply.syncPending || receipt?.syncPending ? "转发已受理，部分记录等待同步" : "转发成功",
      })
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "请先核对转发结果")
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>转发消息</DialogTitle>
          <DialogDescription>按原消息顺序转发；部分失败时仅重试失败的会话。</DialogDescription>
        </DialogHeader>
        <fieldset disabled={pending || !!receipt || !!error} className="grid min-w-0 gap-3 text-sm">
          <legend>选择消息 · {selected.length}</legend>
          <div className="max-h-40 overflow-auto rounded-md border p-2">
            {available.map((row) => (
              <label key={row.id} className="flex items-center gap-2 p-1">
                <input
                  type="checkbox"
                  checked={selected.includes(row.id)}
                  onChange={() => setSelected(toggle(selected, row.id))}
                />
                <span className="truncate">
                  {row.author}：{row.text}
                </span>
              </label>
            ))}
          </div>
          <label className="flex gap-2">
            <input type="checkbox" checked={merged} onChange={(e) => setMerged(e.target.checked)} />
            合并转发（至少两条）
          </label>
          <div>目标会话 · {targets.length}/20</div>
          <div className="max-h-40 overflow-auto rounded-md border p-2">
            {!destinations.length && "暂无其他可发送的会话"}
            {destinations.map((r) => (
              <label key={r.id} className="flex gap-2 p-1">
                <input
                  type="checkbox"
                  checked={targets.includes(r.id)}
                  onChange={() => setTargets(toggle(targets, r.id))}
                />
                {r.title}
              </label>
            ))}
          </div>
        </fieldset>
        {receipt && (
          <p role="status">
            {receipt.failed.length} 个会话转发失败：
            {destinations
              .filter((r) => receipt.failed.includes(r.id))
              .map((r) => r.title)
              .join("、")}
          </p>
        )}
        {(error || invalid) && (
          <p role="alert" className="text-sm text-destructive">
            {error || "会话或消息已变化，请重新选择"}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            关闭
          </Button>
          <Button
            disabled={
              pending ||
              invalid ||
              !!error ||
              !targets.length ||
              targets.length > 20 ||
              selected.length < (merged ? 2 : 1)
            }
            onClick={() => void perform(send)}
          >
            {receipt ? "仅重试失败会话" : "确认转发"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MessageControls({ tools, row }: { tools: Tools; row: ReadMessage }) {
  const { target, writer, draft } = tools
  const { perform, pending, showToast } = useAction()
  const [editable, setEditable] = useState(false),
    [forward, setForward] = useState(false)
  const info = row.details
  if (row.kind === "revoked" && editable && draft)
    return (
      <button
        type="button"
        disabled={pending || !!draft.review || draft.submitting}
        onClick={() =>
          void perform(async () => {
            await result(
              writer.reedit({ ...target, messageId: row.id, snapshotId: draft.snapshotId }),
            )
            setEditable(false)
          })
        }
      >
        重新编辑
      </button>
    )
  if (!info) return null
  return (
    <>
      {info.canReact && (
        <MessageReactionPicker
          align={row.mine ? "end" : "start"}
          onSelect={(text) =>
            perform(async () => {
              await result(
                writer.react({
                  ...target,
                  messageId: row.id,
                  text,
                  reacted: !info.reactions.some((r) => r.text === text && r.mine),
                }),
              )
            })
          }
        />
      )}
      {info.canForward && (
        <button type="button" className="hover:underline" onClick={() => setForward(true)}>
          转发
        </button>
      )}
      {forward && <Forward tools={tools} source={row} onClose={() => setForward(false)} />}
      {info.canStartTopic && (
        <Confirm
          label="创建话题"
          description="以这条消息为起点创建独立话题？"
          onConfirm={async () => {
            const reply = await result(
              writer.topic({ ...target, action: "create", messageId: row.id }),
            )
            showToast({
              status: "success",
              title: reply.syncPending ? "话题已创建，正在同步" : "话题已创建，请在会话列表中打开",
            })
          }}
        />
      )}
      {info.canRevoke && (
        <Confirm
          label="撤回"
          description="确认撤回这条消息？其他成员将无法再查看原文。"
          onConfirm={async () => {
            const reply = await result(writer.revoke({ ...target, messageId: row.id }))
            setEditable(reply.editable)
          }}
        />
      )}
    </>
  )
}
export function Reactions({ row, tools }: { row: ReadMessage; tools: Tools }) {
  const { perform, pending } = useAction()
  if (!row.details?.reactions.length) return null
  return (
    <div className="flex flex-wrap gap-1">
      {row.details.reactions.map((reaction) => (
        <span className="flex items-center gap-1" key={reaction.text}>
          <Button
            size="sm"
            variant={reaction.mine ? "secondary" : "outline"}
            aria-pressed={reaction.mine}
            disabled={!row.details?.canReact || pending}
            onClick={() =>
              void perform(async () => {
                await result(
                  tools.writer.react({
                    ...tools.target,
                    messageId: row.id,
                    text: reaction.text,
                    reacted: !reaction.mine,
                  }),
                )
              })
            }
          >
            {reaction.text} {reaction.count}
          </Button>
          <ReactionPeople target={tools.target} id={row.id} text={reaction.text} />
        </span>
      ))}
    </div>
  )
}
export function Poll({
  vote,
  tools,
  messageId,
}: {
  vote: VoteView
  tools: Tools
  messageId: string
}) {
  const [selected, setSelected] = useState<string[]>([])
  const { pending, perform } = useAction()
  const voted = vote.mine.length > 0
  return (
    <fieldset
      disabled={!tools.room.canSend || pending || voted}
      className="mt-3 grid min-w-52 gap-2 border-t pt-2"
    >
      <legend className="text-xs text-muted-foreground">
        {vote.selection === "single" ? "单选" : "多选"} · {vote.total} 人已投票
      </legend>
      {vote.options.map((option) => (
        <label key={option.id} className="flex items-center gap-2">
          <input
            type={vote.selection === "single" ? "radio" : "checkbox"}
            name={messageId}
            checked={(voted ? vote.mine : selected).includes(option.id)}
            onChange={(event) =>
              setSelected(
                vote.selection === "single"
                  ? [option.id]
                  : event.target.checked
                    ? [...selected, option.id]
                    : selected.filter((id) => id !== option.id),
              )
            }
          />
          {option.label}
          <span className="ml-auto text-xs text-muted-foreground">{option.count} 票</span>
        </label>
      ))}
      {voted ? (
        <span className="text-xs">已投票</span>
      ) : (
        <Button
          size="sm"
          disabled={!selected.length}
          onClick={() =>
            void perform(async () => {
              await result(tools.writer.vote({ ...tools.target, messageId, optionIds: selected }))
            })
          }
        >
          提交投票
        </Button>
      )}
    </fieldset>
  )
}
