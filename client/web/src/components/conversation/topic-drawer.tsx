import * as React from "react"
import { LoaderCircle, X } from "@/components/icons"
import { toast } from "sonner"
import { type ClientMessage } from "@/lib/client-data-api"
import { getClientDataErrorMessage } from "@/lib/client-data-state"
import { createConversationMentionLabelResolver } from "@/lib/conversation-mention-labels"
import { useClientData } from "@/lib/client-data-context"
import { emptyConversationDraft,type ConversationDraftMention } from "@/lib/conversation-drafts"
import {type DraftController} from "@/hooks/use-conversation-drafts"
import {draftReview} from "@/features/chat/composer/draft-review"
import {
  formatConversationMessageSummary,
  toConversationPanelMessage,
} from "@/lib/conversation-message-presenter"
import {
  ConversationPanel,
  type ConversationPanelMessage,
} from "@/components/conversation-panel"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { useHistoryNavigation } from "@/features/chat/history/use-history-navigation"
import { composerSend } from "@/features/chat/composer-send"
import {
  TopicArchiveMenu,
  TopicArchiveConfirmDialog,
} from "@/features/topics/topic-archive"
import { TopicRemovalSync } from "@/features/topics/topic-removal-sync"
import { useTopicDetail } from "@/features/topics/use-topic-detail"

const emptyMessages: ClientMessage[] = []
type TopicDrawerProps = {
  draftState: DraftController
  conversationId: string
  onOpenChange: (open: boolean) => void
  open: boolean
}

export function TopicDrawer(props: TopicDrawerProps) {
  return (
    <TopicDrawerContent
      key={`${props.conversationId}:${props.open ? "open" : "closed"}`}
      {...props}
    />
  )
}

function TopicDrawerContent({
  draftState,
  conversationId,
  onOpenChange,
  open,
}: TopicDrawerProps) {
  const data = useClientData()
  const {
    compactConversationMessages,
    contactApps,
    contacts,
    getConversationMessageState,
    loadBeforeConversationMessages,
    markConversationRead,
    me,
    registerConversationMessageView,
    respondToChoice,
    revokeConversationMessage,
    setMessageReaction,
    usersById,
  } = data
  const {
    conversation,
    detail,
    loading,
    error,
    parentRevision,
    mutating,
    participate,
    archive,
    archiveConfirmOpen,
    setArchiveConfirmOpen,
  } = useTopicDetail(conversationId, open)
  const {connect,updateConversationDraft}=draftState
  const id=open && conversation?.id===conversationId ? conversationId : ""
  React.useLayoutEffect(()=>connect(id),[connect,id])
  const {text:draft,mentions:draftMentions,replyTarget}=draftState.drafts[id] ?? emptyConversationDraft
  const [richTextMode, setRichTextMode] = React.useState(false)
  const compactTopicMessages = React.useCallback(() => {
    compactConversationMessages(conversation?.id ?? "")
  }, [compactConversationMessages, conversation?.id])
  const messageState = conversation
    ? getConversationMessageState(conversation.id)
    : undefined
  const clientMessages = messageState?.messages ?? emptyMessages
  const historyNavigation = useHistoryNavigation(conversationId, messageState)
  const messagesById = React.useMemo(
    () => new Map(clientMessages.map((message) => [message.id, message])),
    [clientMessages]
  )
  const contactsById = React.useMemo(
    () => new Map(contacts.map((contact) => [contact.id, contact])),
    [contacts]
  )
  const appsById = React.useMemo(() => {
    const result = new Map<string, (typeof contactApps)[number]>()
    for (const app of contactApps) {
      result.set(app.id, app)
      result.set(app.name, app)
    }
    return result
  }, [contactApps])
  const mentionLabelResolver = React.useMemo(
    () =>
      createConversationMentionLabelResolver({
        appsById,
        contactsById,
        conversationMembers: conversation?.members,
        currentUser: me,
      }),
    [appsById, contactsById, conversation?.members, me]
  )
  const messages = React.useMemo(
    () =>
      conversation
        ? clientMessages.map((message) =>
            toConversationPanelMessage(
              message,
              conversation,
              me,
              usersById,
              appsById,
              messagesById,
              mentionLabelResolver
            )
          )
        : [],
    [
      appsById,
      clientMessages,
      conversation,
      me,
      mentionLabelResolver,
      messagesById,
      usersById,
    ]
  )

  React.useEffect(() => {
    if (
      !open ||
      !conversation ||
      !conversation.topic?.participating ||
      !messageState?.loaded ||
      messageState.viewMode === "history" ||
      conversation.lastReadSeq >= conversation.lastMessageSeq
    ) {
      return
    }
    void markConversationRead(conversation.id).catch(() => undefined)
  }, [conversation, markConversationRead, messageState, open])

  function updateDraft(value: string, mentions: ConversationDraftMention[]) {
    updateConversationDraft(id,current=>({...current,text:value,mentions}))
  }

  function replyToMessage(message: ConversationPanelMessage) {
    updateConversationDraft(id,current=>({...current,replyTarget:{
      author: message.author,
      id: message.id,
      summary: formatConversationMessageSummary(message, mentionLabelResolver),
    }}))
  }

  const {
    sendMessage,
    sendFileMessage: sendFile,
    sendImageMessage: sendImage,
    sendStickerMessage: sendSticker,
    sendVideoMessage: sendVideo,
    sendVoiceMessage: sendVoice,
  } = composerSend(data,draftState, {
    conversationId: id,
    state: messageState ?? undefined,
    draft,
    richTextMode,
    replyToMessageId: replyTarget?.id,
  })
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      {open && (
        <>
          <TopicRemovalSync
            conversationId={conversationId}
            onRemoved={() => onOpenChange(false)}
            parentConversationId={detail?.parentConversation.id}
          />
        </>
      )}
      <SheetContent
        className="min-h-0 gap-0 overflow-hidden p-0 data-[side=right]:w-[80vw] data-[side=right]:sm:max-w-400"
        showCloseButton={false}
      >
        <SheetTitle className="sr-only">话题</SheetTitle>
        <SheetDescription className="sr-only">
          查看并参与当前消息创建的话题
        </SheetDescription>
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            正在加载话题
          </div>
        ) : error || !conversation ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-sm text-muted-foreground">
            <span>{error || "话题不存在"}</span>
            <Button onClick={() => onOpenChange(false)} variant="secondary">
              关闭
            </Button>
          </div>
        ) : (
          <ConversationPanel
            conversation={conversation}
            currentUserId={me.id}
            draft={draft}
            draftMentions={draftMentions}
            headerActions={
              <>
                {detail?.canArchive &&
                  detail.permissionsRevision === parentRevision &&
                  conversation.canSend !== false &&
                  !conversation.topic?.archived && (
                    <TopicArchiveMenu
                      disabled={mutating}
                      onSelect={() => setArchiveConfirmOpen(true)}
                    />
                  )}
                <SheetClose asChild>
                  <Button aria-label="关闭话题" size="icon-sm" variant="ghost">
                    <X className="size-4" />
                  </Button>
                </SheetClose>
              </>
            }
            historyError={messageState?.error ?? null}
            historyLoading={Boolean(
              messageState && !messageState.loaded && !messageState.error
            )}
            historyLoadingBefore={Boolean(messageState?.loadingBefore)}
            historyNavigation={historyNavigation}
            mentionLabelResolver={mentionLabelResolver}
            messages={messages}
            onCancelReply={() => updateConversationDraft(id,current=>({...current,replyTarget:null}))}
            onDraftBlur={draftState.flushDrafts}
            onCompactMessages={compactTopicMessages}
            onRegisterMessageView={registerConversationMessageView}
            onDraftChange={updateDraft}
            onLoadBeforeMessages={() =>
              loadBeforeConversationMessages(conversation.id)
            }
            onReplyToMessage={replyToMessage}
            onRevokeMessage={(message) =>
              void revokeConversationMessage(conversation.id, message.id).catch(
                (requestError) =>
                  toast.error(
                    getClientDataErrorMessage(requestError, "撤回消息失败")
                  )
              )
            }
            onSetMessageReaction={async (message, text, reacted) => {
              await setMessageReaction(
                conversation.id,
                message.id,
                text,
                reacted
              )
            }}
            onRespondToChoice={(message, optionIds) =>
              respondToChoice(conversation.id, message.id, optionIds)
            }
            onRichTextModeChange={setRichTextMode}
            onSendFile={sendFile}
            onSendImage={sendImage}
            onSendSticker={sendSticker}
            onSendMessage={sendMessage}
            onSendVideo={sendVideo}
            onSendVoice={sendVoice}
            readOnlyFooter={
              detail?.canParticipate &&
              detail.permissionsRevision === parentRevision &&
              conversation.canSend !== false &&
              !conversation.topic?.participating &&
              !conversation.topic?.archived ? (
                <div className="flex items-center justify-between gap-3 border-t bg-muted/30 px-5 py-3">
                  <span className="text-sm text-muted-foreground">
                    参与后可发言，并在会话列表中看到该话题
                  </span>
                  <Button
                    disabled={mutating}
                    onClick={() => void participate()}
                    type="button"
                  >
                    {mutating && (
                      <LoaderCircle className="size-4 animate-spin" />
                    )}
                    参与话题
                  </Button>
                </div>
              ) : conversation.canSend!==false && !conversation.topic?.archived ? draftReview(draftState,id):undefined
            }
            readOnly={
              conversation.topic?.archived || conversation.canSend === false
            }
            readOnlyReason={
              conversation.canSend === false && !conversation.topic?.archived
                ? conversation.topic?.parentConversationType === "app"
                  ? "你当前无权直接使用此应用"
                  : "当前会话不能发送消息"
                : undefined
            }
            replyTarget={replyTarget}
            richTextMode={richTextMode}
            sending={Boolean(messageState?.sending)}
          />
        )}
      </SheetContent>
      <TopicArchiveConfirmDialog
        onConfirm={() => void archive()}
        onOpenChange={setArchiveConfirmOpen}
        open={archiveConfirmOpen}
        saving={mutating}
      />
    </Sheet>
  )
}
