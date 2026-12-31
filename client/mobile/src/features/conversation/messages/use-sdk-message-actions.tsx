import { uiChoice } from "@/core/ui-message"
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AppState, Keyboard, ScrollView } from "react-native"
import { addMessageSelectionActionListener, type MessageSelectionAction } from "@/native/message-selection-actions"
import * as Clipboard from "expo-clipboard"
import {
  formatClientMessageBodySummary,
  type MessageMentionLabelResolver,
  type PresentedMessage,
} from "@/domain/messages/message-presenter"
import { isMessageChoiceAnswered } from "@/domain/messages/message-choices"
import {
  allowsMessageAction,
  type ConversationPermissions,
  type MessageAction,
} from "@/domain/messages/conversation-permissions"
import { EmojiSection } from "@/features/conversation/composer/composer-accessory-panel"
import { triggerMessageActionHaptic } from "@/features/conversation/messages/message-haptics"
import { emojiItems } from "@/features/conversation/composer/emoji-catalog"
import { addStickerFavorite, stickerError, type StickerFavoriteAPI } from "@/features/conversation/stickers/sticker-resources"
import type { MessageComposerHandle } from "@/features/conversation/composer/message-composer"
import type { MentionSelection } from "@/features/conversation/composer/mention-draft"
import { XGUIActionSheet, XGUIDialog, useXGUIToast } from "@/xgui"
import type { SDKClient } from "@/adapters/sdk/contracts"
import type { ClientMessage } from "@/core/models"
import { forwardableIds, type ForwardMode } from "@/features/send-to/forward-batch"

const emojiValues = emojiItems.map(([value]) => value)
const nativePermissions = {
  copy: "copy",
  create_topic: "createTopic",
  forward: "forward",
  more: undefined,
  multi_select: "forward",
  react: "addReaction",
  reply: "reply",
  revoke: "revoke",
} as const satisfies Record<MessageSelectionAction, MessageAction | undefined>

export function useMessageActions(
  client: { messages: Pick<SDKClient["messages"], "vote" | "react" | "revoke">; stickers: StickerFavoriteAPI },
  conversationId: string,
  history: {
    messages: PresentedMessage[]
    confirmed: ClientMessage[]
    resolveMentionLabel: MessageMentionLabelResolver
  },
  permissions: ConversationPermissions,
  interactive: boolean,
  onCreateTopic?: (messageId: string) => Promise<void>,
) {
  const toast = useXGUIToast()
  const [menuId, setMenuId] = useState("")
  const [open, setOpen] = useState(false)
  const [choosingReaction, setChoosingReaction] = useState(false)
  const [replyId, setReplyId] = useState("")
  const [revokeId, setRevokeId] = useState("")
  const [forward, setForward] = useState<{ messageIds: string[]; mode: ForwardMode } | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null)
  const [error, setError] = useState("")
  const [working, setWorking] = useState(false)
  const busy = useRef(false)
  const composer = useRef<MessageComposerHandle>(null)
  const attachComposer = useCallback((handle: MessageComposerHandle | null) => {
    composer.current = handle
  }, [])
  const isComposerFocused = useCallback(() => composer.current?.isFocused() ?? false, [])
  const { messages, confirmed, resolveMentionLabel } = history
  const selecting = !!selected || !!forward
  const eligible = useMemo(
    () => (permissions.forward && selecting ? forwardableIds(confirmed, conversationId) : new Set<string>()),
    [permissions.forward, selecting, confirmed, conversationId],
  )
  const picked = selected ? [...eligible].filter((id) => selected.has(id)) : []
  // 选择期间撤回或失权时，不得悄悄用剩余消息替换已确认的批次。
  if (
    (forward && forward.messageIds.some((id) => !eligible.has(id))) ||
    (selected && (!permissions.forward || selected.size !== picked.length))
  ) {
    setForward(null)
    setSelected(null)
    setError("所选消息已变化，请重新选择。")
  }
  function toggle(id: string) {
    if (!selected || !eligible.has(id)) return
    if (!selected.has(id) && selected.size >= 50) {
      setError("一次最多选择 50 条消息。")
      return
    }
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setError("")
    setSelected(next)
  }
  function actionable(id: string, action?: MessageAction, owner = client) {
    if (
      owner !== client ||
      !id ||
      !confirmed.some(
        (m) =>
          m.conversationId === conversationId && m.id === id && m.seq > 0 && !m.revokedAt && !m.virtualType,
      )
    )
      return
    const row = messages.find((m) => m.id === id)
    if (!row) return
    if (action) return allowsMessageAction(permissions, action, row) ? row : undefined
    if (!allowsMessageAction(permissions, "forward", row) && !allowsMessageAction(permissions, "copy", row))
      return
    return row
  }
  const latest = useRef<typeof actionable>(() => undefined)
  useLayoutEffect(() => {
    latest.current = (id, action, owner) =>
      interactive && AppState.currentState === "active" ? actionable(id, action, owner) : undefined
    return () => {
      latest.current = () => undefined
    }
  })
  const menu = actionable(menuId),
    reply = actionable(replyId, "reply"),
    revoke = actionable(revokeId, "revoke")
  if (menuId && !menu) {
    setMenuId("")
    setOpen(false)
  }
  if (replyId && !reply) setReplyId("")
  if (revokeId && !revoke) setRevokeId("")
  const canReact = !!menu && allowsMessageAction(permissions, "addReaction", menu)
  if (choosingReaction && !canReact) setChoosingReaction(false)
  const summary = (row: PresentedMessage) => formatClientMessageBodySummary(row.body, resolveMentionLabel)

  function startSelection(messageId: string) {
    setSelected(new Set([messageId]))
    setError("")
  }

  useLayoutEffect(() => {
    if (!permissions.reply || !interactive || selecting || open || revokeId) return
    const subscription = addMessageSelectionActionListener(({ action, messageId }) => {
      if (AppState.currentState !== "active" || busy.current) return
      const row = latest.current(messageId, nativePermissions[action], client)
      if (!row || (row.body.type !== "text" && row.body.type !== "markdown")) return
      if (action === "copy") {
        void Clipboard.setStringAsync(summary(row)).then(
          () => toast.show({ message: "已复制", modal: false, type: "text", duration: 1000 }),
          () => toast.show({ message: "复制失败", modal: false, type: "error" }),
        )
      } else if (action === "more" || action === "react") {
        openMenu(row, action === "react")
      } else if (action === "reply") {
        setReplyId(messageId)
        composer.current?.focus()
      } else if (action === "forward" || action === "multi_select") {
        composer.current?.dismissAccessory()
        Keyboard.dismiss()
        if (action === "multi_select") startSelection(messageId)
        else setForward({ mode: "separate", messageIds: [messageId] })
      } else if (action === "revoke" && row.canRevoke) setRevokeId(messageId)
      else if (action === "create_topic" && !row.topic && onCreateTopic) void onCreateTopic(messageId)
    })
    return () => subscription?.remove()
  })

  function openMenu(message: PresentedMessage, showReactions = false) {
    if (busy.current || !latest.current(message.id)) return
    void triggerMessageActionHaptic()
    Keyboard.dismiss()
    composer.current?.dismissAccessory()
    setChoosingReaction(showReactions)
    setMenuId(message.id)
    setOpen(true)
  }

  async function perform(
    id: string,
    action: MessageAction,
    operation: (row: PresentedMessage) => Promise<unknown>,
  ) {
    const row = latest.current(id, action, client)
    if (!row || busy.current) return
    busy.current = true
    setWorking(true)
    setError("")
    try {
      await operation(row)
    } catch (reason) {
      if (action === "favorite") {
        if (latest.current(id, action, client)) setError(stickerError(reason))
        return
      }
      const code = (reason as { code?: string })?.code
      setError(
        code === "offline"
          ? "当前离线，消息操作需要联网。"
          : code === "forbidden"
            ? "当前账号无权执行这个操作。"
            : "操作结果未确认，请先核对消息状态。",
      )
    } finally {
      busy.current = false
      setWorking(false)
    }
  }
  function favorite(item: PresentedMessage) {
    return perform(item.id, "favorite", async ({ body }) => {
      if (body.type !== "sticker" || item.body.type !== "sticker" || body.stickerId !== item.body.stickerId) return
      const message = await addStickerFavorite(client.stickers, body.stickerId)
      if (latest.current(item.id, "favorite", client)) toast.show({ message, modal: false, type: "text" })
    })
  }
  function react(id: string, text: string, reacted: boolean) {
    return perform(id, reacted ? "addReaction" : "removeReaction", async (row) => {
      if (row.reactions.some((r) => r.text === text && r.reactedByMe) === reacted) return
      await client.messages.react({ conversationId, messageId: id, text, reacted })
    })
  }
  function vote(id: string, optionIds: string[]) {
    return perform(id, "vote", async (row) => {
      const body = row.body.type === "ui" ? uiChoice(row.body) : row.body
      if (!body || body.type !== "choice") return
      if (row.body.type !== "ui" && (!row.choice || isMessageChoiceAnswered(row.choice))) return
      const choices = new Set(optionIds)
      const valid = body.options.map((item) => item.id).filter((key) => choices.has(key))
      if (
        !valid.length ||
        valid.length !== optionIds.length ||
        (body.selection === "single" && valid.length !== 1)
      )
        return
      await client.messages.vote({ conversationId, messageId: id, optionIds: valid })
    })
  }
  return {
    vote,
    attachComposer,
    isComposerFocused,
    dismissAccessory: () => composer.current?.dismissAccessory(),
    insertMention: (target: MentionSelection) => {
      if (permissions.send) composer.current?.insertMention(target)
    },
    error,
    forward,
    closeForward: (submitted = false) => {
      setForward(null)
      if (submitted) setSelected(null)
    },
    selection: selected ? { selected, eligible, toggle } : undefined,
    cancelSelection: () => {
      setSelected(null)
      setError("")
    },
    forwardSelected: () => {
      if (picked.length >= 2 && picked.every((id) => latest.current(id, "forward", client))) {
        setForward({ mode: "merged", messageIds: picked })
      }
    },
    replyTarget: reply ? { id: reply.id, author: reply.author, summary: summary(reply) } : null,
    clearReply: (id?: string) => setReplyId((previous) => (!id || id === previous ? "" : previous)),
    onLongPress: openMenu,
    react,
    sheets: (
      <>
        {menu && interactive ? (
          <XGUIActionSheet
            title={choosingReaction ? "贴表情" : "消息操作"}
            description={summary(menu)}
            descriptionNumberOfLines={2}
            open={open}
            onOpenChange={setOpen}
            onAnimationComplete={(shown) => {
              if (!shown) setMenuId("")
            }}
            actions={
              choosingReaction
                ? []
                : [
                    ...(client.stickers && allowsMessageAction(permissions, "favorite", menu)
                      ? [{ label: "收藏该表情", deferUntilClosed: true, onPress: () => void favorite(menu) }]
                      : []),
                    ...(onCreateTopic && allowsMessageAction(permissions, "createTopic", menu)
                      ? [
                          {
                            label: "创建话题",
                            deferUntilClosed: true,
                            onPress: () =>
                              void perform(menu.id, "createTopic", async (row) => {
                                if (!row.topic) await onCreateTopic(row.id)
                              }),
                          },
                        ]
                      : []),
                    ...(permissions.reply
                      ? [
                          {
                            label: "回复",
                            deferUntilClosed: true,
                            onPress: () => {
                              if (!latest.current(menu.id, "reply")) return
                              setReplyId(menu.id)
                              composer.current?.focus()
                            },
                          },
                        ]
                      : []),
                    ...(permissions.forward
                      ? [
                          {
                            label: "转发",
                            deferUntilClosed: true,
                            onPress: () => {
                              if (latest.current(menu.id, "forward"))
                                setForward({ mode: "separate", messageIds: [menu.id] })
                            },
                          },
                        ]
                      : []),
                    ...(canReact
                      ? [
                          {
                            label: "贴表情",
                            closeOnPress: false,
                            onPress: () => setChoosingReaction(true),
                          },
                        ]
                      : []),
                    ...(permissions.forward
                      ? [
                          {
                            label: "多选",
                            deferUntilClosed: true,
                            onPress: () => {
                              if (latest.current(menu.id, "forward", client)) startSelection(menu.id)
                            },
                          },
                        ]
                      : []),
                    ...(allowsMessageAction(permissions, "copy", menu)
                      ? [
                          {
                            label: "复制",
                            onPress: () =>
                              void perform(menu.id, "copy", async (row) => {
                                const copied = await Clipboard.setStringAsync(summary(row))
                                if (latest.current(row.id))
                                  toast.show({
                                    message: copied ? "已复制" : "复制失败",
                                    modal: false,
                                    type: "text",
                                    duration: 1000,
                                  })
                              }),
                          },
                        ]
                      : []),
                    ...(allowsMessageAction(permissions, "revoke", menu)
                      ? [
                          {
                            label: "撤回",
                            destructive: true,
                            deferUntilClosed: true,
                            onPress: () => {
                              if (latest.current(menu.id, "revoke")) setRevokeId(menu.id)
                            },
                          },
                        ]
                      : []),
                  ]
            }
          >
            {choosingReaction ? (
              <ScrollView style={{ maxHeight: 224 }} nestedScrollEnabled>
                <EmojiSection
                  label="所有表情"
                  values={emojiValues}
                  disabled={working}
                  onSelect={(text) => {
                    setOpen(false)
                    void react(menu.id, text, !menu.reactions.some((r) => r.text === text && r.reactedByMe))
                  }}
                />
              </ScrollView>
            ) : null}
          </XGUIActionSheet>
        ) : null}
        {interactive && revoke?.canRevoke ? (
          <XGUIDialog
            open
            title="确认撤回这条消息？"
            dismissible
            onOpenChange={(shown) => {
              if (!shown) setRevokeId("")
            }}
            actions={[
              { label: "取消", onPress: () => setRevokeId("") },
              {
                label: "撤回",
                variant: "destructive",
                disabled: working,
                onPress: () => {
                  setRevokeId("")
                  void perform(revoke.id, "revoke", async (row) => {
                    await client.messages.revoke(conversationId, row.id)
                  })
                },
              },
            ]}
          />
        ) : null}
      </>
    ),
  }
}
