import * as React from "react"
import { useClientData } from "@/lib/client-data-context"
import { useConversationDrafts } from "@/hooks/use-conversation-drafts"
import { draftReview } from "@/features/chat/composer/draft-review"
import { useConversationStatus } from "@/hooks/use-conversation-status"
import { emptyConversationDraft } from "@/lib/conversation-drafts"
import { CreateGroupConversationDialog } from "@/components/conversation/create-group-conversation-dialog"
import { ForwardMessageDialog } from "@/components/conversation/forward-message-dialog"
import { ConversationSidebar } from "@/components/conversation/conversation-sidebar"
import { ConversationTopicsDialog } from "@/components/conversation/conversation-topics-dialog"
import { TopicArchiveAction } from "@/features/topics/topic-archive"
import { TopicDrawer } from "@/components/conversation/topic-drawer"
import { ConversationPanel } from "@/components/conversation-panel"
import { SidebarProvider } from "@/components/ui/sidebar"
import { useChatNavigation } from "@/features/chat/use-chat-navigation"
import { useChatPresentation } from "@/features/chat/use-chat-presentation"
import { useMessageForward } from "@/features/chat/use-message-forward"
import { useActiveHistory } from "@/features/chat/use-active-history"
import { composerSend } from "@/features/chat/composer-send"
import { CreateTopicConfirmDialog } from "@/features/chat/create-topic-confirm-dialog"
import { useChatTopics } from "@/features/chat/use-chat-topics"
import { usePanelActions } from "@/features/chat/use-panel-actions"

export function ChatPage() {
  const data = useClientData()
  const {
    contactApps,
    contactGroups,
    contacts,
    conversations,
    me,
    registerConversationMessageView,
    refreshContacts,
    setConversationPinned,
    setConversationMuted,
  } = data
  const [richTextMode, setRichTextMode] = React.useState(false)
  const [createGroupDialogOpen, setCreateGroupDialogOpen] =
    React.useState(false)
  const topics = useChatTopics()
  const { openTopicDrawer, closeTopicDrawer, topicDrawerConversationId } =
    topics
  const draftState = useConversationDrafts()
  const { drafts, flushDrafts, updateConversationDraft } = draftState
  const {
    activeConversation,
    activeConversationId,
    selectConversation,
    selectDirectoryItem,
    selectMessageSearchResult,
    deleteConversation,
    startGroupConversation,
  } = useChatNavigation(draftState, openTopicDrawer)
  const {connect}=draftState
  React.useLayoutEffect(()=>connect(activeConversationId),[connect,activeConversationId])
  const activeConversationType = activeConversation?.type
  const conversationStatus = useConversationStatus({
    conversationId: activeConversationId,
    supported:
      activeConversationType === "direct" || activeConversationType === "app",
  })
  const activeDraft = drafts[activeConversationId] ?? emptyConversationDraft
  const draft = activeDraft.text
  const replyTarget = activeDraft.replyTarget
  const {
    activeMessageState,
    activeHistoryNavigation,
    historyLoading,
    compactActiveConversationMessages,
    loadBeforeMessages,
  } = useActiveHistory(activeConversation)
  const {
    activeConversationReadOnlyReason,
    activeMentionLabelResolver,
    activeMentionLabelResolverRef,
    activeClientMessagesByIdRef,
    activeConversationOnline,
    contactsById,
    contactAppsByLookup,
    activeMessages,
    activeClientMessages,
  } = useChatPresentation(activeConversation, activeMessageState?.messages)
  const forward = useMessageForward(
    activeConversationId,
    activeClientMessages,
    activeClientMessagesByIdRef
  )
  const send = composerSend(data, draftState, {
    conversationId: activeConversationId,
    state: activeMessageState,
    draft,
    replyToMessageId: replyTarget?.id,
    richTextMode,
  })
  const actions = usePanelActions(
    activeConversationId,
    updateConversationDraft,
    activeMentionLabelResolverRef
  )

  return (
    <SidebarProvider
      className="min-h-0 min-w-0 flex-1"
      style={
        {
          "--sidebar-width": "18rem",
        } as React.CSSProperties
      }
    >
      <ConversationSidebar
        activeConversationId={activeConversationId}
        appsById={contactAppsByLookup}
        contactApps={contactApps}
        contactGroups={contactGroups}
        contacts={contacts}
        contactsById={contactsById}
        conversations={conversations}
        currentUser={me}
        drafts={drafts}
        onCreateGroup={() => {
          setCreateGroupDialogOpen(true)
          void Promise.resolve(refreshContacts()).catch(() => undefined)
        }}
        onDismissConversation={deleteConversation}
        onOpenGlobalSearch={() =>
          void Promise.resolve(refreshContacts()).catch(() => undefined)
        }
        onSelectDirectoryItem={(item) => void selectDirectoryItem(item)}
        onSelectConversation={selectConversation}
        onSelectMessageResult={(result) =>
          void selectMessageSearchResult(result)
        }
        onSetConversationMuted={setConversationMuted}
        onSetConversationPinned={setConversationPinned}
      />

      <ConversationPanel
        key={activeConversationId || "empty"}
        conversation={activeConversation}
        conversationOnline={activeConversationOnline}
        currentUserId={me.id}
        draft={draft}
        draftMentions={activeDraft.mentions}
        historyError={activeMessageState?.error ?? null}
        historyLoading={historyLoading}
        historyLoadingBefore={Boolean(activeMessageState?.loadingBefore)}
        historyNavigation={activeHistoryNavigation}
        headerActions={
          activeConversation?.type === "topic" ? (
            activeConversation.canSend !== false ? (
              <TopicArchiveAction conversationId={activeConversation.id} />
            ) : undefined
          ) : activeConversation ? (
            <ConversationTopicsDialog
              conversation={activeConversation}
              onOpenTopic={openTopicDrawer}
            />
          ) : undefined
        }
        mentionLabelResolver={activeMentionLabelResolver}
        messages={activeMessages}
        conversationStatus={conversationStatus.status}
        messageSelection={forward.visibleMessageSelection}
        onCancelMessageSelection={forward.messageSelection.cancel}
        onCancelReply={actions.clearReplyTarget}
        onCompactMessages={compactActiveConversationMessages}
        onRegisterMessageView={registerConversationMessageView}
        onDraftBlur={() => {
          conversationStatus.onBlur()
          flushDrafts()
        }}
        onDraftFocus={conversationStatus.onFocus}
        onDraftPresenceChange={conversationStatus.onDraftChange}
        onDraftChange={actions.setDraft}
        onCreateTopic={
          activeConversation?.type === "topic" ||
          activeConversation?.canSend === false
            ? undefined
            : (message) =>
                topics.requestCreateTopic(activeConversationId, message)
        }
        onForwardMessage={forward.forwardSingleMessage}
        onForwardSelectedMessages={forward.forwardSelectedMessages}
        onReplyToMessage={actions.replyToMessage}
        onRevokeMessage={actions.revokeMessage}
        onSetMessageReaction={actions.updateMessageReaction}
        onRespondToChoice={actions.respondToActiveChoice}
        onRichTextModeChange={setRichTextMode}
        onSendFile={send.sendFileMessage}
        onSendImage={send.sendImageMessage}
        onSendSticker={send.sendStickerMessage}
        onSendVideo={send.sendVideoMessage}
        onSendVoice={send.sendVoiceMessage}
        onLoadBeforeMessages={loadBeforeMessages}
        onOpenTopic={openTopicDrawer}
        onSendMessage={send.sendMessage}
        onStartMessageSelection={forward.startMessageSelection}
        onToggleMessageSelection={forward.toggleMessageSelection}
        replyTarget={replyTarget}
        richTextMode={richTextMode}
        readOnly={
          activeConversation?.topic?.archived ||
          activeConversation?.canSend === false
        }
        readOnlyReason={activeConversationReadOnlyReason}
        readOnlyFooter={activeConversationReadOnlyReason ? undefined : draftReview(draftState,activeConversationId)}
        sending={Boolean(activeMessageState?.sending)}
      />

      <CreateGroupConversationDialog
        apps={contactApps}
        contacts={contacts}
        currentUserId={me.id}
        open={createGroupDialogOpen}
        onCreate={startGroupConversation}
        onOpenChange={setCreateGroupDialogOpen}
      />
      <CreateTopicConfirmDialog {...topics.confirmation} />
      {forward.forwardOperation && (
        <ForwardMessageDialog
          conversations={conversations}
          messageCount={forward.forwardOperation.messageIds.length}
          onComplete={forward.messageSelection.cancel}
          onForward={forward.submitForwardOperation}
          onOpenChange={(open) => {
            if (!open) {
              forward.setForwardOperation(null)
            }
          }}
          open
        />
      )}
      <TopicDrawer
        draftState={draftState}
        conversationId={topicDrawerConversationId}
        onOpenChange={(open) => {
          if (!open) {
            closeTopicDrawer()
          }
        }}
        open={Boolean(topicDrawerConversationId)}
      />
    </SidebarProvider>
  )
}
