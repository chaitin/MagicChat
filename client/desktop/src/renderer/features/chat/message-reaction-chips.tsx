import { useContext, useEffect, useRef, useState } from "react"
import { SdkBubbleTarget } from "./message-bodies/context"
import { Loading03Icon } from "@hugeicons/core-free-icons"
import type { DesktopMessage, DesktopMessageReactionUser } from "../../../shared/account-data"
import { participantFallback, participantName } from "../../../shared/participant-name"
import { ContactProfilePopover } from "@/components/avatar/contact-profile-popover"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { ScrollArea } from "@/components/ui/scroll-area"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { MentionLabelResolver } from "@/lib/message-mentions"
import { cn } from "@/lib/utils"

type Reaction = DesktopMessage["reactions"][number]

export function MessageReactionChips({
  targetId,
  theme,
  conversationId,
  messageId,
  reactions,
  expandBubble,
  pendingKeys,
  resolveLabel,
  onSetReaction,
}: {
  targetId: string
  theme: "light" | "dark"
  conversationId: string
  messageId: string
  reactions: DesktopMessage["reactions"]
  expandBubble: boolean
  pendingKeys: ReadonlySet<string>
  resolveLabel: MentionLabelResolver
  onSetReaction: (text: string, reacted: boolean) => Promise<void>
}) {
  return (
    <div
      className={cn(
        "mt-2 flex max-w-full min-w-0 flex-wrap items-center justify-start gap-1",
        !expandBubble && "[contain:inline-size]",
      )}
    >
      {reactions.map((reaction) => {
        const pending = pendingKeys.has(`${messageId}\0${reaction.text}`)
        return (
          <div
            key={reaction.text}
            className="inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 rounded-md bg-background/70 px-2 py-0.5 text-xs text-foreground whitespace-normal"
          >
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded-sm outline-none transition-opacity hover:opacity-70 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-50"
              disabled={pending}
              aria-label={`${reaction.reactedByMe ? "移除" : "添加"}表情 ${reaction.text}`}
              onClick={() => void onSetReaction(reaction.text, !reaction.reactedByMe)}
            >
              <span className="font-emoji">{reaction.text}</span>
            </button>
            <ReactionUsersPopover
              key={JSON.stringify([
                messageId,
                reaction.count,
                reaction.users[0]?.type,
                reaction.users[0]?.id,
                reaction.reactedByMe,
              ])}
              targetId={targetId}
              theme={theme}
              conversationId={conversationId}
              messageId={messageId}
              reaction={reaction}
              resolveLabel={resolveLabel}
            />
          </div>
        )
      })}
    </div>
  )
}

function ReactionUsersPopover({
  targetId,
  theme,
  conversationId,
  messageId,
  reaction,
  resolveLabel,
}: {
  targetId: string
  theme: "light" | "dark"
  conversationId: string
  messageId: string
  reaction: Reaction
  resolveLabel: MentionLabelResolver
}) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [users, setUsers] = useState<DesktopMessageReactionUser[]>([])
  const target = useContext(SdkBubbleTarget)
  const requestVersionRef = useRef(0)
  const labelRef = useRef<HTMLSpanElement>(null)
  const first = reaction.users[0]
  const knownName = first && reactionName(first, resolveLabel)
  const [fetched, setFetched] = useState<DesktopMessageReactionUser>()
  // 旧消息可能只有计数，或只有未收录的成员 ID。只为视口内缺少姓名的回应补查。
  useEffect(() => {
    const api = window.desktop?.chatTools
    const label = labelRef.current
    if (!target || !api || !label || knownName) return
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry.isIntersecting) return
      observer.disconnect()
      void api
        .reactionUsers({ ...target, messageId, text: reaction.text })
        .then((result) => {
          if (active && result.ok) setFetched(result.data[0])
        })
        .catch(() => {})
    })
    observer.observe(label)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [target, messageId, reaction.text, knownName])
  const current = users[0] ?? fetched
  const name =
    (current && reactionName(current, resolveLabel)) ??
    knownName ??
    participantFallback(current?.type ?? first?.type)
  if (reaction.count === 1) {
    const participant = current ?? first
    const label = (
      <span ref={labelRef} className="min-w-0 truncate" title={name}>
        {name}
      </span>
    )
    if (!participant?.id) return label
    return (
      <ContactProfilePopover
        type={participant.type ?? "user"}
        id={participant.id}
        fallbackName={name}
        triggerClassName="min-w-0 max-w-full shrink text-foreground"
      >
        {label}
      </ContactProfilePopover>
    )
  }

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    const requestVersion = ++requestVersionRef.current
    if (!nextOpen || !window.desktop) return
    setLoading(true)
    setError("")
    if (target && window.desktop.chatTools) {
      void window.desktop.chatTools
        .reactionUsers({ ...target, messageId, text: reaction.text })
        .then((result) => {
          if (requestVersionRef.current !== requestVersion) return
          if (!result.ok) throw Error(result.error.message)
          setUsers(result.data)
        })
        .catch(() => {
          if (requestVersionRef.current === requestVersion) setError("加载参与者失败")
        })
        .finally(() => {
          if (requestVersionRef.current === requestVersion) setLoading(false)
        })
      return
    }
    void window.desktop.accountData
      .listMessageReactionUsers({
        targetId,
        conversationId,
        messageId,
        text: reaction.text,
      })
      .then(async (result) => {
        if (requestVersionRef.current !== requestVersion) return
        if (!result.ok) throw new Error(result.error.message)
        const missing = result.data.filter(
          (user) =>
            user.type !== "app" && !user.name && !resolveLabel({ type: "user", id: user.id }),
        )
        const batches: string[][] = []
        for (let index = 0; index < missing.length; index += 100) {
          batches.push(missing.slice(index, index + 100).map((user) => user.id))
        }
        const resolved = await Promise.all(
          batches.map(async (userIds) => {
            const names = await window.desktop!.accountData.resolveUserNames({ targetId, userIds })
            if (!names.ok) throw new Error(names.error.message)
            return names.data
          }),
        )
        if (requestVersionRef.current !== requestVersion) return
        const names = new Map(resolved.flat().map((user) => [user.id.toLowerCase(), user.name]))
        setUsers(
          result.data.map((user) => ({
            ...user,
            name: names.get(user.id.toLowerCase()) || user.name,
          })),
        )
      })
      .catch(() => {
        if (requestVersionRef.current === requestVersion) setError("加载参与者失败")
      })
      .finally(() => {
        if (requestVersionRef.current === requestVersion) setLoading(false)
      })
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex min-w-0 cursor-pointer rounded-sm text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          aria-label={`查看表情 ${reaction.text} 的 ${reaction.count} 位参与者`}
        >
          <span ref={labelRef} className="truncate" title={name}>
            {name}
          </span>
          <span className="shrink-0">等人</span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" aria-label="表情参与者" className="w-48 p-1">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" aria-hidden />
            正在加载
          </div>
        ) : error ? (
          <div className="py-8 text-center text-sm text-muted-foreground">{error}</div>
        ) : users.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">暂无参与者</div>
        ) : (
          <ScrollArea viewportClassName="max-h-60 [&>div]:block! [&>div]:w-full!">
            <ul>
              {users.map((user) => {
                const type = user.type ?? "user"
                const name = reactionName(user, resolveLabel) ?? participantFallback(type)
                return (
                  <li key={type + ":" + user.id}>
                    <ContactProfilePopover
                      type={type}
                      id={user.id}
                      fallbackName={name}
                      triggerClassName="h-8 w-full items-center gap-2 px-2 hover:bg-muted"
                    >
                      <EntityAvatar
                        targetId={targetId}
                        type={type}
                        id={user.id}
                        theme={theme}
                        size={22}
                        label={name + "头像"}
                      />
                      <span className="truncate text-sm" title={name}>
                        {name}
                      </span>
                    </ContactProfilePopover>
                  </li>
                )
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  )
}

function reactionName(user: DesktopMessageReactionUser, resolveLabel: MentionLabelResolver) {
  return participantName(
    user.id,
    user.name,
    resolveLabel({ type: user.type ?? "user", id: user.id }),
  )
}
