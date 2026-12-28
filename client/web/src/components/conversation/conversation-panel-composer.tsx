import * as React from "react"
import {
  Film,
  ImageIcon,
  LoaderCircle,
  Mic,
  Paperclip,
  Smile,
  X,
} from "@/components/icons"
import {
  useAttachments,
  type AttachmentActions,
} from "@/features/chat/composer/use-attachments"
import { useComposerDraft } from "@/features/chat/composer/use-composer-draft"
import {
  type ClientConversation,
  type ClientMessage,
} from "@/lib/client-data-api"
import type { ConversationDraftMention } from "@/lib/conversation-drafts"
import type { VoiceMessageRecording } from "@/lib/voice-message"
import {
  createMentionCandidates,
  filterMentionCandidates,
  getMentionTrigger,
  getVisibleMentionIndex,
  insertDraftMention,
  insertTextareaText,
  isImeCompositionKeyEvent,
  syncDraftMentions,
  type MentionCandidate,
  type MentionTrigger,
} from "@/lib/conversation-composer"
import { type ExpressionItem } from "@/components/expression-picker"
import { ExpressionPickerPopover } from "@/components/expression-picker-popover"
import { VoiceInputDialog } from "@/components/conversation/voice-input-dialog"
import { MentionCandidateMenu } from "@/components/conversation/mention-candidate-menu"
import { MarkdownIcon } from "@/components/icons/markdown-icon"
import { Button } from "@/components/ui/button"
import { SendFileMessageDialog } from "@/components/send-file-message-dialog"
import { SendImageMessageDialog } from "@/components/send-image-message-dialog"
import { SendVideoMessageDialog } from "@/components/send-video-message-dialog"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Toggle } from "@/components/ui/toggle"
import type {
  ConversationPanelComposerHandle,
  ConversationPanelMentionTarget,
  ConversationPanelReplyTarget,
} from "@/lib/conversation-panel-types"

export const ConversationPanelComposer = React.forwardRef<
  ConversationPanelComposerHandle,
  AttachmentActions & {
    conversation: ClientConversation
    draft: string
    draftMentions: ConversationDraftMention[]
    replyTarget: ConversationPanelReplyTarget | null
    onCancelReply: () => void
    onDraftBlur?: () => void
    onDraftFocus?: () => void
    onDraftPresenceChange?: (draft: string) => void
    onDraftChange: (draft: string, mentions: ConversationDraftMention[]) => void
    onSendVoice: (voice: VoiceMessageRecording) => Promise<ClientMessage | null>
    onRichTextModeChange: (richTextMode: boolean) => void
    onSendMessage: (content?: string) => Promise<boolean>
    richTextMode: boolean
    sending: boolean
  }
>(function ConversationPanelComposer(
  {
    conversation,
    draft,
    draftMentions,
    replyTarget,
    onCancelReply,
    onDraftBlur,
    onDraftFocus,
    onDraftPresenceChange,
    onDraftChange,
    onSendFile,
    onSendImage,
    onSendVideo,
    onSendVoice,
    onRichTextModeChange,
    onSendMessage,
    richTextMode,
    sending,
  },
  ref
) {
  const attachments = useAttachments({
    onSendFile,
    onSendImage,
    onSendVideo,
    sending,
  })
  const {
    localDraft,
    localDraftMentions,
    localDraftRef,
    setLocalDraftContent,
    flushLocalDraft,
    submitDraft,
  } = useComposerDraft({
    conversationId: conversation.id,
    draft,
    draftMentions,
    onDraftChange,
    onDraftPresenceChange,
    onDraftBlur,
    onSendMessage,
  })
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const previousSendingRef = React.useRef(sending)
  const shouldFocusAfterSendingRef = React.useRef(false)
  const [expressionPickerOpen, setExpressionPickerOpen] = React.useState(false)
  const [voiceInputDialogOpen, setVoiceInputDialogOpen] = React.useState(false)
  const [mentionTrigger, setMentionTrigger] =
    React.useState<MentionTrigger | null>(null)
  const [selectedMentionIndex, setSelectedMentionIndex] = React.useState(0)
  const mentionCandidates = React.useMemo(() => {
    const group =
      conversation.type === "group" ||
      conversation.topic?.parentConversationType === "group"
    const members = conversation.members ?? []
    return createMentionCandidates(
      group
        ? members
        : members.filter(
            (member) =>
              member.type === "app" &&
              member.id === "00000000-0000-0000-0000-000000000001"
          ),
      group
    )
  }, [
    conversation.members,
    conversation.topic?.parentConversationType,
    conversation.type,
  ])
  const filteredMentionCandidates = React.useMemo(
    () =>
      filterMentionCandidates(mentionCandidates, mentionTrigger?.query ?? ""),
    [mentionCandidates, mentionTrigger?.query]
  )

  React.useImperativeHandle(ref, () => ({
    focus() {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    },
    focusAtEnd() {
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current
        if (!textarea) {
          return
        }

        textarea.focus()
        textarea.setSelectionRange(textarea.value.length, textarea.value.length)
      })
    },
    insertMention(target) {
      insertMentionTarget(target)
    },
    openDroppedFile: attachments.openDroppedFile,
  }))
  React.useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  React.useEffect(() => {
    if (!replyTarget) {
      return
    }

    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })

    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [replyTarget])

  React.useEffect(() => {
    const wasSending = previousSendingRef.current
    previousSendingRef.current = sending

    if (sending || !wasSending || !shouldFocusAfterSendingRef.current) {
      return
    }

    shouldFocusAfterSendingRef.current = false
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }

    textarea.focus()
  }, [sending])

  function handleDraftChange(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const nextDraft = event.target.value
    const cursor = event.target.selectionStart
    const nextMentions = syncDraftMentions(
      localDraftMentions,
      localDraft,
      nextDraft
    )

    setLocalDraftContent(nextDraft, nextMentions)
    updateMentionTrigger(nextDraft, cursor)
  }

  function updateMentionTrigger(value: string, cursor: number) {
    if (mentionCandidates.length === 0) {
      setMentionTrigger(null)
      setSelectedMentionIndex(0)
      return
    }

    setMentionTrigger(getMentionTrigger(value, cursor))
    setSelectedMentionIndex(0)
  }

  function handleSendMessage() {
    return submitDraft(() => {
      shouldFocusAfterSendingRef.current = true
      setMentionTrigger(null)
      setSelectedMentionIndex(0)
    })
  }
  function handleComposerKeyDown(
    event: React.KeyboardEvent<HTMLTextAreaElement>
  ) {
    if (isImeCompositionKeyEvent(event)) {
      return
    }

    if (mentionTrigger && filteredMentionCandidates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setSelectedMentionIndex(
          (currentIndex) =>
            (currentIndex + 1) % filteredMentionCandidates.length
        )
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setSelectedMentionIndex(
          (currentIndex) =>
            (currentIndex - 1 + filteredMentionCandidates.length) %
            filteredMentionCandidates.length
        )
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        setMentionTrigger(null)
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        insertMentionCandidate(
          filteredMentionCandidates[
            getVisibleMentionIndex(
              selectedMentionIndex,
              filteredMentionCandidates.length
            )
          ] ?? filteredMentionCandidates[0]
        )
        return
      }
    }

    if (event.key !== "Enter") {
      return
    }

    if (event.shiftKey || event.ctrlKey) {
      event.preventDefault()
      insertTextareaText(event.currentTarget, "\n", handleTextareaValueChange)
      return
    }

    event.preventDefault()
    handleSendMessage()
  }

  function handleTextareaValueChange(value: string, cursor?: number) {
    setLocalDraftContent(
      value,
      syncDraftMentions(localDraftMentions, localDraft, value)
    )
    updateMentionTrigger(value, cursor ?? value.length)
  }

  function insertMentionCandidate(candidate: MentionCandidate | undefined) {
    if (!candidate) {
      return
    }

    const textarea = textareaRef.current
    const cursor = textarea?.selectionStart ?? localDraft.length
    const trigger = getMentionTrigger(localDraft, cursor)

    insertMentionTarget(candidate, {
      end: cursor,
      start: trigger?.start ?? cursor,
    })
  }

  function insertMentionTarget(
    target: ConversationPanelMentionTarget,
    range?: {
      end: number
      start: number
    }
  ) {
    const textarea = textareaRef.current
    const selectionStart =
      range?.start ?? textarea?.selectionStart ?? localDraft.length
    const selectionEnd = range?.end ?? textarea?.selectionEnd ?? selectionStart

    const inserted = insertDraftMention(
      localDraft,
      localDraftMentions,
      target,
      selectionStart,
      selectionEnd
    )

    setLocalDraftContent(inserted.value, inserted.mentions)
    setMentionTrigger(null)
    setSelectedMentionIndex(0)

    window.requestAnimationFrame(() => {
      if (!textareaRef.current) {
        return
      }

      textareaRef.current.focus()
      textareaRef.current.setSelectionRange(inserted.cursor, inserted.cursor)
    })
  }

  function handleExpressionSelect(item: ExpressionItem) {
    if (sending) {
      return
    }

    const textarea = textareaRef.current

    if (!textarea) {
      handleTextareaValueChange(localDraft + item.value)
      setExpressionPickerOpen(false)
      return
    }

    insertTextareaText(textarea, item.value, handleTextareaValueChange)
    setExpressionPickerOpen(false)
    window.requestAnimationFrame(() => {
      textarea.focus()
    })
  }

  return (
    <footer
      className="shrink-0 border-t p-4"
      data-testid="conversation-panel-composer"
    >
      <input
        ref={attachments.fileInputRef}
        className="hidden"
        onChange={attachments.handleFileInputChange}
        type="file"
      />
      <input
        ref={attachments.imageInputRef}
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={attachments.handleImageInputChange}
        type="file"
      />
      {onSendVideo && (
        <input
          ref={attachments.videoInputRef}
          accept="video/mp4,video/webm"
          className="hidden"
          onChange={attachments.handleVideoInputChange}
          type="file"
        />
      )}
      <div
        className="flex w-full flex-col gap-2"
        data-testid="conversation-panel-composer-content"
      >
        {replyTarget && (
          <div
            className="flex min-h-11 items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2"
            data-testid="conversation-reply-preview"
          >
            <div className="min-w-0">
              <div className="truncate text-xs font-medium">
                回复 {replyTarget.author}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {replyTarget.summary}
              </div>
            </div>
            <Button
              aria-label="取消回复"
              disabled={sending}
              onClick={onCancelReply}
              size="icon-sm"
              title="取消回复"
              type="button"
              variant="ghost"
            >
              <X className="size-4" />
            </Button>
          </div>
        )}
        <div className="relative" data-testid="conversation-panel-editor-row">
          <InputGroup>
            <InputGroupTextarea
              ref={textareaRef}
              value={localDraft}
              onBlur={() => {
                flushLocalDraft()
                onDraftBlur?.()
              }}
              onFocus={() => {
                onDraftPresenceChange?.(localDraftRef.current.text)
                onDraftFocus?.()
              }}
              onChange={handleDraftChange}
              onKeyDown={handleComposerKeyDown}
              onSelect={(event) =>
                updateMentionTrigger(
                  event.currentTarget.value,
                  event.currentTarget.selectionStart
                )
              }
              onPaste={attachments.handleComposerPaste}
              placeholder={richTextMode ? "输入 Markdown 消息" : "输入消息"}
              className="max-h-48 min-h-24"
            />
            <InputGroupAddon
              align="block-end"
              className="justify-between gap-2"
              data-testid="conversation-panel-toolbar-row"
            >
              <div className="flex items-center gap-1">
                <ExpressionPickerPopover
                  align="start"
                  onSelect={handleExpressionSelect}
                  open={expressionPickerOpen}
                  onOpenChange={setExpressionPickerOpen}
                >
                  <InputGroupButton
                    aria-label="选择表情"
                    disabled={sending}
                    size="icon-sm"
                    title="选择表情"
                  >
                    <Smile className="size-4" />
                  </InputGroupButton>
                </ExpressionPickerPopover>
                <InputGroupButton
                  aria-label="上传文件"
                  disabled={sending}
                  onClick={attachments.handleFileButtonClick}
                  size="icon-sm"
                  title="上传文件"
                >
                  <Paperclip className="size-4" />
                </InputGroupButton>
                <InputGroupButton
                  aria-label="插入图片"
                  disabled={sending || attachments.imagePreparing}
                  onClick={attachments.handleImageButtonClick}
                  size="icon-sm"
                  title="插入图片"
                >
                  {attachments.imagePreparing ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <ImageIcon className="size-4" />
                  )}
                </InputGroupButton>
                {onSendVideo && (
                  <InputGroupButton
                    aria-label="插入视频"
                    disabled={sending}
                    onClick={attachments.handleVideoButtonClick}
                    size="icon-sm"
                    title="插入视频"
                  >
                    <Film className="size-4" />
                  </InputGroupButton>
                )}
                <Toggle
                  aria-label="支持 markdown"
                  className="size-8 p-0"
                  disabled={sending}
                  onPressedChange={onRichTextModeChange}
                  pressed={richTextMode}
                  size="sm"
                  title="支持 markdown"
                  type="button"
                >
                  <MarkdownIcon className="size-4" />
                </Toggle>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <InputGroupButton
                  aria-label="语音输入"
                  disabled={sending}
                  onClick={() => setVoiceInputDialogOpen(true)}
                  size="icon-sm"
                  title="语音输入"
                  variant="ghost"
                >
                  <Mic className="size-4" />
                </InputGroupButton>
                <InputGroupButton
                  aria-label="发送消息"
                  className="bg-(--weui-brand-3) text-white hover:bg-(--weui-brand-4) dark:text-white"
                  onClick={handleSendMessage}
                  size="sm"
                  variant="default"
                >
                  <span aria-hidden="true">发送</span>
                </InputGroupButton>
              </div>
            </InputGroupAddon>
          </InputGroup>
          {mentionTrigger && filteredMentionCandidates.length > 0 && (
            <MentionCandidateMenu
              candidates={filteredMentionCandidates}
              onSelect={insertMentionCandidate}
              selectedIndex={selectedMentionIndex}
            />
          )}
        </div>
      </div>
      <SendFileMessageDialog
        conversationName={conversation.name}
        file={attachments.selectedFile}
        onConfirm={() => void attachments.handleFileSendConfirm()}
        onOpenChange={attachments.handleFileDialogOpenChange}
        open={attachments.fileDialogOpen}
        sending={sending}
      />
      <SendImageMessageDialog
        caption={attachments.imageCaption}
        conversationName={conversation.name}
        image={attachments.selectedImage}
        mentionCandidates={mentionCandidates}
        onCaptionChange={attachments.setImageCaption}
        onConfirm={(caption) =>
          void attachments.handleImageSendConfirm(caption)
        }
        onOpenChange={attachments.handleImageDialogOpenChange}
        open={attachments.imageDialogOpen}
        sending={sending}
      />
      {onSendVideo && (
        <SendVideoMessageDialog
          caption={attachments.videoCaption}
          conversationName={conversation.name}
          mentionCandidates={mentionCandidates}
          onCaptionChange={attachments.setVideoCaption}
          onConfirm={(caption) =>
            void attachments.handleVideoSendConfirm(caption)
          }
          onOpenChange={attachments.handleVideoDialogOpenChange}
          open={attachments.videoDialogOpen}
          sending={attachments.videoSending}
          video={attachments.selectedVideo}
        />
      )}
      <VoiceInputDialog
        onSendText={onSendMessage}
        onSendVoice={onSendVoice}
        onOpenChange={setVoiceInputDialogOpen}
        open={voiceInputDialogOpen}
        sending={sending}
      />
    </footer>
  )
})
