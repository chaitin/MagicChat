import * as React from "react"

import {
  createPinyinSearchText,
  normalizePinyinSearchQuery,
} from "@/lib/pinyin-search"
import { Loader2Icon, Search } from "lucide-react"
import { toast } from "sonner"

import { ConversationSelectionAvatar } from "@/components/conversation/conversation-selection-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import type {
  ClientConversation,
  ClientCardSendInput,
} from "@/lib/client-data-api"
import { useClientData } from "@/lib/client-data-context"
import { isValidCardSendInput } from "@/hooks/use-conversation-senders"
import { cn } from "@/lib/utils"

type SendCard = (
  conversationId: string,
  card: ClientCardSendInput
) => Promise<unknown | null>

type SendCardDialogProps = {
  card: ClientCardSendInput
  onOpenChange: (open: boolean) => void
  open: boolean
}

export function SendCardDialog(props: SendCardDialogProps) {
  const { conversations, sendConversationCard } = useClientData()
  return (
    <SendCardDialogContent
      {...props}
      conversations={conversations}
      sendConversationCard={sendConversationCard}
    />
  )
}

export function StandaloneEntityCardDialog(
  props: Omit<SendCardDialogProps, "card"> & {
    card: Extract<ClientCardSendInput, { type: "entity_card" }>
  }
) {
  return <StandaloneCardDialog {...props} />
}

// 只交接待分享内容。会话列表不离开主窗口，必须由用户选择接收方并确认。
export function WorkspaceShareHost() {
  const { me } = useClientData()
  const [pending, setPending] = React.useState<{
    account: string
    card: ClientCardSendInput
  } | null>(null)
  React.useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return
    const channel = new BroadcastChannel("dianbao:share:" + me.id)
    let busy = pending?.account === me.id
    channel.onmessage = ({ data }) => {
      if (data?.kind !== "offer" || typeof data.id !== "string") return
      if (busy) {
        channel.postMessage({ kind: "busy", id: data.id })
        return
      }
      try {
        if (
          !["card", "entity_card"].includes(data.card?.type) ||
          !isValidCardSendInput(data.card)
        )
          return
      } catch {
        return
      }
      busy = true
      setPending({ account: me.id, card: data.card })
      channel.postMessage({ kind: "accepted", id: data.id })
    }
    return () => channel.close()
  }, [me.id, pending])
  return pending?.account === me.id ? (
    <SendCardDialog
      open
      card={pending.card}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
    />
  ) : null
}

export function StandaloneCardDialog({
  card,
  onOpenChange,
  open,
}: SendCardDialogProps) {
  const { me } = useClientData()
  const offer = React.useEffectEvent(() => card)
  const finish = React.useEffectEvent((message: string) => {
    toast.info(message)
    onOpenChange(false)
  })
  React.useEffect(() => {
    if (!open) return
    if (typeof BroadcastChannel === "undefined") {
      finish("当前浏览器不支持跨窗口分享")
      return
    }
    const channel = new BroadcastChannel("dianbao:share:" + me.id)
    const id = crypto.randomUUID()
    const timer = window.setTimeout(
      () => finish("请先打开同一账号的聊天主窗口，再重试分享"),
      3000
    )
    channel.onmessage = ({ data }) => {
      if (data?.id !== id) return
      window.clearTimeout(timer)
      finish(
        data.kind === "accepted"
          ? "请到聊天主窗口选择会话并确认发送"
          : "请先完成主窗口中的分享"
      )
    }
    let active = true
    queueMicrotask(() => {
      if (active) channel.postMessage({ kind: "offer", id, card: offer() })
    })
    return () => {
      active = false
      window.clearTimeout(timer)
      channel.close()
    }
  }, [me.id, open])
  return null
}

function SendCardDialogContent({
  card,
  conversations,
  onOpenChange,
  open,
  sendConversationCard,
}: SendCardDialogProps & {
  conversations: ClientConversation[]
  sendConversationCard: SendCard
}) {
  const [keyword, setKeyword] = React.useState("")
  const [selectedConversationId, setSelectedConversationId] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const visibleConversations = React.useMemo(() => {
    const sendableConversations = conversations.filter(
      (conversation) => !conversation.topic?.archived
    )
    const normalizedKeyword = normalizePinyinSearchQuery(keyword)
    if (!normalizedKeyword) {
      return sendableConversations
    }

    return sendableConversations.filter((conversation) =>
      createPinyinSearchText([conversation.name]).includes(normalizedKeyword)
    )
  }, [conversations, keyword])

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && submitting) {
      return
    }
    if (!nextOpen) {
      setKeyword("")
      setSelectedConversationId("")
    }
    onOpenChange(nextOpen)
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedConversationId || submitting) {
      return
    }

    setSubmitting(true)
    try {
      const message = await sendConversationCard(selectedConversationId, card)
      if (!message) {
        return
      }
      const conversation = conversations.find(
        (candidate) => candidate.id === selectedConversationId
      )
      toast.success(
        typeof message === "object" &&
          "deliveryStatus" in message &&
          message.deliveryStatus === "sending"
          ? "卡片已加入发送队列"
          : conversation
            ? `已发送到 ${conversation.name}`
            : "卡片已发送"
      )
      setKeyword("")
      setSelectedConversationId("")
      onOpenChange(false)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent
        aria-describedby={undefined}
        className="gap-5 sm:max-w-lg"
        showCloseButton={!submitting}
      >
        <DialogHeader>
          <DialogTitle className="text-base">发送到对话</DialogTitle>
        </DialogHeader>

        <form className="grid gap-4" onSubmit={handleSubmit}>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="搜索会话"
              className="pl-8"
              disabled={submitting}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索会话"
              type="search"
              value={keyword}
            />
          </div>

          <div className="h-80 overflow-y-auto rounded-md border">
            <RadioGroup
              aria-label="目标会话"
              className="grid-cols-[minmax(0,1fr)] gap-1 p-2"
              disabled={submitting}
              onValueChange={setSelectedConversationId}
              value={selectedConversationId}
            >
              {visibleConversations.map((conversation) => {
                const selected = conversation.id === selectedConversationId
                const radioId = `card-target-${conversation.id}`

                return (
                  <Item
                    asChild
                    className={cn(
                      "min-w-0 cursor-pointer px-2 py-1.5 hover:bg-muted",
                      selected && "bg-primary/10"
                    )}
                    key={conversation.id}
                    size="sm"
                  >
                    <Label htmlFor={radioId}>
                      <ItemMedia>
                        <ConversationSelectionAvatar
                          conversation={conversation}
                        />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="max-w-full min-w-0">
                          <span className="min-w-0 truncate">
                            {conversation.name}
                          </span>
                          <Badge className="shrink-0" variant="secondary">
                            {conversationTypeLabel(conversation.type)}
                          </Badge>
                        </ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <RadioGroupItem
                          aria-label={conversation.name}
                          id={radioId}
                          value={conversation.id}
                        />
                      </ItemActions>
                    </Label>
                  </Item>
                )
              })}
              {visibleConversations.length === 0 && (
                <div className="px-3 py-10 text-center text-sm text-muted-foreground">
                  没有匹配的会话
                </div>
              )}
            </RadioGroup>
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={submitting} type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button
              disabled={!selectedConversationId || submitting}
              type="submit"
            >
              {submitting && (
                <Loader2Icon aria-hidden="true" className="animate-spin" />
              )}
              发送
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function conversationTypeLabel(type: ClientConversation["type"]) {
  switch (type) {
    case "group":
      return "群聊"
    case "app":
      return "Agent"
    default:
      return "私聊"
  }
}
