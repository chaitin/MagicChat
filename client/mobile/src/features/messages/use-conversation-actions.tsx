import { useLayoutEffect, useRef, useState } from "react"
import { useXGUIToast } from "@/xgui"
import { isBuiltinAssistantConversation } from "@/domain/conversations/conversation-order"
import { ConversationActionSheet } from "@/features/messages/conversation-action-sheet"
import type { ConversationListItemModel as Item } from "@/features/messages/conversation-list-model"
import { DismissConversationActionSheet } from "@/features/messages/dismiss-conversation-dialog"
import type { SDKClient } from "@/adapters/sdk/contracts"

type Command = "pin" | "mute" | "dismiss"

export function useConversationActions(
  client: { conversations: Pick<SDKClient["conversations"], Command> },
  items: Item[],
  active: boolean,
) {
  const [menu, setMenu] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [pending, setPending] = useState<Command | null>(null)
  const toast = useXGUIToast()
  const busy = useRef(false)
  const current = useRef<Item[]>([])
  useLayoutEffect(() => {
    current.current = active ? items : []
    return () => {
      current.current = []
    }
  }, [items, active])
  const item = items.find((row) => row.conversation.id === menu) ?? null
  const candidate = items.find((row) => row.conversation.id === deleting)

  async function apply(id: string, command: Command, value = false) {
    // 长按菜单在退场后执行。不要把延迟回调用到新页面或已移除的会话。
    const row = current.current.find((entry) => entry.conversation.id === id)?.conversation
    if (!row || busy.current || row.type === "topic") return
    if (command === "pin" && (isBuiltinAssistantConversation(row) || row.pinned === value)) return
    if (command === "mute" && row.notificationMuted === value) return
    busy.current = true
    setPending(command)
    toast.show({
      type: "loading",
      duration: 0,
      message:
        command === "dismiss"
          ? "正在删除"
          : command === "pin"
            ? value
              ? "正在置顶"
              : "正在取消置顶"
            : value
              ? "正在开启消息免打扰"
              : "正在关闭消息免打扰",
    })
    try {
      if (command === "dismiss") await client.conversations.dismiss(id)
      else await client.conversations[command](id, value)
      toast.hide()
    } catch (reason) {
      toast.hide()
      if (current.current.length)
        toast.show({
          type: "error",
          modal: false,
          message:
            (reason as { code?: string })?.code === "offline"
              ? "当前离线，无法修改会话。"
              : "会话操作未确认，请刷新列表核对。",
        })
    } finally {
      setPending(null)
      busy.current = false
    }
  }
  return {
    handlers: {
      onConversationLongPress(row: Item) {
        if (!busy.current) {
          setMenu(row.conversation.id)
          setOpen(true)
        }
      },
      onConversationDelete(row: Item) {
        if (!busy.current) setDeleting(row.conversation.id)
      },
      onConversationPinnedChange: (row: Item, value: boolean) =>
        void apply(row.conversation.id, "pin", value),
      onConversationMutedChange: (row: Item, value: boolean) =>
        void apply(row.conversation.id, "mute", value),
    },
    sheets: (
      <>
        <ConversationActionSheet
          item={item}
          open={active && open && !!item}
          onOpenChange={setOpen}
          activeAction={pending === "dismiss" ? null : pending}
          onAnimationComplete={(shown) => {
            if (!shown) setMenu(null)
          }}
          onDelete={() => setDeleting(menu)}
          onPinnedChange={(value) => {
            if (menu) void apply(menu, "pin", value)
          }}
          onMutedChange={(value) => {
            if (menu) void apply(menu, "mute", value)
          }}
        />
        <DismissConversationActionSheet
          conversationName={candidate?.conversation.name ?? ""}
          open={active && !!candidate}
          deleting={pending === "dismiss"}
          onBeforeConfirm={() => {}}
          onConfirm={() => {
            if (deleting) void apply(deleting, "dismiss")
          }}
          onOpenChange={(shown) => {
            if (!shown) setDeleting(null)
          }}
        />
      </>
    ),
  }
}
