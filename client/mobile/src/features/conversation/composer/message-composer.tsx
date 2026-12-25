import AddCircleIcon from "@hugeicons/core-free-icons/dist/esm/AddCircleIcon"
import KeyboardIcon from "@hugeicons/core-free-icons/dist/esm/KeyboardIcon"
import Mic01Icon from "@hugeicons/core-free-icons/dist/esm/Mic01Icon"
import SmileIcon from "@hugeicons/core-free-icons/dist/esm/SmileIcon"
import type { IconData } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react"
import {
  Keyboard,
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type TextInput as NativeTextInput,
  useWindowDimensions,
} from "react-native"
import { useReducedMotion } from "react-native-reanimated"
import { Text } from "@/components/mi-sans-text"

import { CompactIconButton } from "@/components/buttons/compact-icon-button"
import type { PreparedClientMessageUpload, PreparedClientVoiceMessage } from "@/data/messages/message-upload"
import type { ServerTarget } from "@/core/server-target"
import {
  ComposerAccessoryPanel,
  type ComposerAccessoryMode,
} from "@/features/conversation/composer/composer-accessory-panel"
import {
  createDraftMentionTemplate,
  findInsertedMentionTrigger,
  getCursorAfterTextChange,
  insertDraftMention,
  syncDraftMentions,
  type DraftMention,
  type MentionSelection,
  type TextSelection,
} from "@/features/conversation/composer/mention-draft"
import type { MentionCandidate } from "@/features/conversation/composer/mention-model"
import { restoreDraft } from "@/features/conversation/composer/text-session"
import { MentionPickerSheet } from "@/features/conversation/composer/mention-picker-sheet"
import {
  pickCameraImageMessage,
  pickFileMessage,
  pickLibraryMediaMessage,
} from "@/features/conversation/composer/message-upload-picker"
import { MessageUploadDialog } from "@/features/conversation/composer/message-upload-dialog"
import { useComposerUpload } from "@/features/conversation/composer/use-composer-upload"
import { MessageVoiceGestureOverlay } from "@/features/conversation/voice/message-voice-gesture-overlay"
import { MessageVoiceDialog } from "@/features/conversation/voice/message-voice-dialog"
import {
  MessageReplyPreview,
  type MessageReplyTarget,
} from "@/features/conversation/composer/message-reply-preview"
import { useComposerVoice } from "@/features/conversation/voice/use-composer-voice"
import { VoiceRecordButton } from "@/features/conversation/voice/voice-record-button"
import { XGUIButton, XGUIInput, XGUISwitch, useXGUITheme } from "@/xgui"
import type { ASRSocket } from "@/realtime/asr-realtime-client"
import { MediaPermissionSettingsDialog } from "@/components/permissions/media-permission-settings-dialog"

export type MessageComposerHandle = {
  dismissAccessory: () => void
  focus: () => void
  isFocused: () => boolean
  insertMention: (target: MentionSelection) => void
}

export type ComposerEntryMode = "text" | "voice" | NonNullable<ComposerAccessoryMode>

const COMPOSER_CONTROL_HEIGHT = 40
const COMPOSER_ICON_BUTTON_SIZE = 34
const COMPOSER_INPUT_GAP = 8
const COMPOSER_INPUT_HORIZONTAL_PADDING = 13
const COMPOSER_LINE_HEIGHT = 22
const COMPOSER_MAX_LINES = 4
const COMPOSER_MAX_CONTROL_HEIGHT = COMPOSER_CONTROL_HEIGHT + COMPOSER_LINE_HEIGHT * (COMPOSER_MAX_LINES - 1)
const COMPOSER_PANEL_HEIGHT = 58
const COMPOSER_EXTRA_BOTTOM_PADDING = 4
const composerLift = { duration: 180, update: { type: LayoutAnimation.Types.easeOut } }
const COMPOSER_PANEL_VERTICAL_CHROME = COMPOSER_PANEL_HEIGHT - COMPOSER_CONTROL_HEIGHT
const COMPOSER_TEXT_VERTICAL_CHROME = COMPOSER_CONTROL_HEIGHT - COMPOSER_LINE_HEIGHT

export const MessageComposer = forwardRef<
  MessageComposerHandle,
  {
    disabled: boolean
    suspended?: boolean
    initialContent?: string
    initialMode?: ComposerEntryMode
    initialMentions?: DraftMention[]
    onDraftChange?: (value: string, mentions: DraftMention[]) => void
    onTypingChange?: (typing: boolean) => void
    transcriptionEnabled?: boolean
    createSpeechSocket?: () => ASRSocket
    onSendTranscript?: (content: string) => Promise<boolean>
    mentionCandidates: MentionCandidate[]
    onClearReply: () => void
    onSend: (content: string) => Promise<boolean>
    onSendUpload: (selection: PreparedClientMessageUpload) => Promise<boolean>
    onSendVoice: (recording: PreparedClientVoiceMessage) => Promise<boolean>
    replyTarget: MessageReplyTarget | null
    sending: boolean
    server: ServerTarget
  }
>(function MessageComposer(
  {
    disabled: inputDisabled,
    suspended = false,
    initialContent = "",
    initialMode,
    initialMentions = [],
    onDraftChange,
    onTypingChange,
    transcriptionEnabled: defaultTranscription = true,
    createSpeechSocket,
    onSendTranscript,
    mentionCandidates,
    onClearReply,
    onSend,
    onSendUpload,
    onSendVoice,
    replyTarget,
    sending,
    server,
  },
  ref,
) {
  const { colors } = useXGUITheme()
  const reducedMotion = useReducedMotion()
  const disabled = inputDisabled || suspended
  const [speechEnabled, setSpeechEnabled] = useState(false)
  if (suspended && speechEnabled) setSpeechEnabled(false)
  const transcriptionEnabled = createSpeechSocket ? speechEnabled : defaultTranscription
  const windowDimensions = useWindowDimensions()
  const inputRef = useRef<NativeTextInput>(null)
  const contentRef = useRef(initialContent)
  const mentionsRef = useRef<DraftMention[]>(initialMentions)
  const mentionTriggerRef = useRef<TextSelection | null>(null)
  const selectionRef = useRef<TextSelection>({ end: initialContent.length, start: initialContent.length })
  const paused = useRef(suspended)
  const focusGeneration = useRef(0)
  const shouldFocusAfterPickerCloseRef = useRef(false)
  const restoreKeyboardAfterMediaPickerRef = useRef(false)
  const [content, setContent] = useState(initialContent)
  const [accessoryMode, setAccessoryMode] = useState<ComposerAccessoryMode>(
    initialMode === "emoji" || initialMode === "attachments" ? initialMode : null,
  )
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false)
  const [pendingSelection, setPendingSelection] = useState<TextSelection>()
  const upload = useComposerUpload({
    disabled: disabled || sending,
    onSend: onSendUpload,
  })
  const voice = useComposerVoice({
    suspended,
    initialVoiceMode: initialMode === "voice",
    createSpeechSocket,
    transcriptionEnabled,
    disabled: disabled || sending || upload.preparing,
    onBeforeModeToggle: () => {
      setAccessoryMode(null)
      setMentionPickerOpen(false)
    },
    onReturnToText: focusInputAfterRender,
    onSendText: onSendTranscript ?? onSend,
    onSendVoice,
    serverUrl: server.url,
  })
  const interactionDisabled = voice.interactionDisabled

  const handleKeyboardShow = useCallback(() => {
    if (!paused.current && inputRef.current?.isFocused()) setAccessoryMode(null)
  }, [])

  // 原生输入框失焦时可能额外发送一次选区事件，不能用它覆盖用户最后的光标位置。
  useLayoutEffect(() => {
    const wasPaused = paused.current
    paused.current = suspended
    if (suspended) {
      focusGeneration.current++
      shouldFocusAfterPickerCloseRef.current = false
      restoreKeyboardAfterMediaPickerRef.current = false
      inputRef.current?.blur()
    } else if (wasPaused) {
      const {start,end} = clampSelection(selectionRef.current, contentRef.current.length)
      inputRef.current?.setSelection(start,end)
    }
  }, [suspended])

  useEffect(() => {
    if (!pendingSelection) return

    const frame = requestAnimationFrame(() => setPendingSelection(undefined))
    return () => cancelAnimationFrame(frame)
  }, [pendingSelection])

  useImperativeHandle(ref, () => ({
    dismissAccessory() {
      setAccessoryMode(null)
    },
    isFocused() {
      return !paused.current && inputRef.current?.isFocused() === true
    },
    focus() {
      voice.leaveMode()
      setAccessoryMode(null)
      setMentionPickerOpen(false)
      focusInputAfterRender()
    },
    insertMention(target) {
      if (!disabled) insertMentionTarget(target)
    },
  }))

  function updateDraft(value: string, mentions: DraftMention[], edited = true) {
    contentRef.current = value
    mentionsRef.current = mentions
    setContent(value)
    if (edited) onDraftChange?.(value, mentions)
  }

  function recordSelection(nextSelection: TextSelection) {
    selectionRef.current = nextSelection
  }

  function requestSelection(nextSelection: TextSelection) {
    recordSelection(nextSelection)
    setPendingSelection(nextSelection)
  }

  function handleContentChange(value: string) {
    if (paused.current) return
    // 硬件键盘输入时没有软键盘弹起事件。
    if (accessoryMode) setAccessoryMode(null)
    onTypingChange?.(Boolean(inputRef.current?.isFocused() && value.trim()))
    const previousValue = contentRef.current
    const nextMentions = syncDraftMentions(mentionsRef.current, previousValue, value)
    const cursor = getCursorAfterTextChange(previousValue, value)
    const nextSelection = { end: cursor, start: cursor }
    const mentionTrigger = findInsertedMentionTrigger(previousValue, value)

    updateDraft(value, nextMentions)
    recordSelection(nextSelection)

    if (mentionTrigger && mentionCandidates.length > 0) {
      mentionTriggerRef.current = mentionTrigger
      setAccessoryMode(null)
      Keyboard.dismiss()
      setMentionPickerOpen(true)
    }
  }

  function handleSelectionChange(event: { nativeEvent: { selection: TextSelection } }) {
    if (paused.current) return
    const nextSelection = event.nativeEvent.selection
    recordSelection(nextSelection)
  }

  function insertMentionTarget(target: MentionSelection, explicitSelection?: TextSelection) {
    insertMentionTargets([target], explicitSelection)
  }

  function insertMentionTargets(targets: MentionSelection[], explicitSelection?: TextSelection) {
    let nextValue = contentRef.current
    let nextMentions = mentionsRef.current
    let nextSelection = explicitSelection ?? selectionRef.current

    for (const target of targets) {
      const result = insertDraftMention({
        mentions: nextMentions,
        selection: nextSelection,
        target,
        value: nextValue,
      })
      nextValue = result.value
      nextMentions = result.mentions
      nextSelection = { end: result.cursor, start: result.cursor }
    }

    updateDraft(nextValue, nextMentions)
    voice.leaveMode()
    requestSelection(nextSelection)
    mentionTriggerRef.current = null
    setAccessoryMode(null)

    if (mentionPickerOpen) {
      shouldFocusAfterPickerCloseRef.current = true
      setMentionPickerOpen(false)
    } else {
      focusInputAfterRender()
    }
  }

  function handleMentionSelect(candidate: MentionCandidate) {
    insertMentionTarget(candidate, mentionTriggerRef.current ?? selectionRef.current)
  }

  function handleMultipleMentionSelect(candidates: MentionCandidate[]) {
    insertMentionTargets(candidates, mentionTriggerRef.current ?? selectionRef.current)
  }

  function handleMentionPickerOpenChange(open: boolean) {
    setMentionPickerOpen(open)
    if (open) {
      setAccessoryMode(null)
      shouldFocusAfterPickerCloseRef.current = false
      return
    }

    mentionTriggerRef.current = null
    shouldFocusAfterPickerCloseRef.current = true
  }

  function handleMentionPickerAnimationComplete(open: boolean) {
    if (open || !shouldFocusAfterPickerCloseRef.current) return

    shouldFocusAfterPickerCloseRef.current = false
    // Android ignores focus requests until the native modal finishes detaching.
    focusInputAfterRender(100)
  }

  function focusInputAfterRender(delay = 0) {
    const generation = focusGeneration.current
    const focus = () => {
      if (!disabled && !paused.current && focusGeneration.current === generation) inputRef.current?.focus()
    }
    if (delay) setTimeout(focus, delay)
    else requestAnimationFrame(focus)
  }

  function restoreKeyboardAfterMediaPicker() {
    if (!restoreKeyboardAfterMediaPickerRef.current) return

    restoreKeyboardAfterMediaPickerRef.current = false
    focusInputAfterRender(100)
  }

  async function handleSend() {
    const draftValue = contentRef.current
    const draftMentions = mentionsRef.current
    const draftSelection = selectionRef.current
    const message = createDraftMentionTemplate(draftValue, draftMentions).trim()
    if (!message || paused.current || disabled || sending) return
    onTypingChange?.(false)

    mentionTriggerRef.current = null
    setMentionPickerOpen(false)
    // 只清空当前输入，不改变键盘的开合状态。持久化由发送方在本地受理后处理。
    updateDraft("", [], false)
    requestSelection({ end: 0, start: 0 })

    if (!(await onSend(message))) {
      const following = { value: contentRef.current, mentions: mentionsRef.current }
      const restored = restoreDraft({ value: draftValue, mentions: draftMentions }, following)
      const end = restored.value.length
      updateDraft(restored.value, restored.mentions ?? [], false)
      requestSelection(following.value ? { start: end, end } : draftSelection)
    }
  }

  function handleAccessoryToggle(mode: Exclude<ComposerAccessoryMode, null>) {
    if (interactionDisabled) return

    if (Platform.OS === "ios" && !reducedMotion && !accessoryMode && !Keyboard.isVisible()) {
      LayoutAnimation.configureNext(composerLift)
    }
    if (mode === "attachments" && accessoryMode !== "attachments") {
      restoreKeyboardAfterMediaPickerRef.current = Keyboard.isVisible()
    }
    Keyboard.dismiss()
    voice.leaveMode()
    setMentionPickerOpen(false)
    setAccessoryMode((current) => (current === mode ? null : mode))
  }

  function handleEmojiPress(emoji: string) {
    if (interactionDisabled) return

    voice.leaveMode()
    const currentValue = contentRef.current
    const selection = clampSelection(selectionRef.current, currentValue.length)
    const nextValue = currentValue.slice(0, selection.start) + emoji + currentValue.slice(selection.end)
    const nextMentions = syncDraftMentions(mentionsRef.current, currentValue, nextValue)
    const cursor = selection.start + emoji.length

    updateDraft(nextValue, nextMentions)
    requestSelection({ end: cursor, start: cursor })
  }

  async function handleUploadPick(picker: () => Promise<PreparedClientMessageUpload | null>) {
    if (interactionDisabled) return

    setAccessoryMode(null)
    const selection = await upload.pick(picker)
    if (!selection) restoreKeyboardAfterMediaPicker()
  }

  function handleUploadCancel() {
    upload.cancel()
    restoreKeyboardAfterMediaPicker()
  }

  async function handleUploadConfirm() {
    if (await upload.confirm()) restoreKeyboardAfterMediaPicker()
  }

  return (
    <>
      <View
        style={{
          backgroundColor: colors.background1,
          borderTopColor: colors.separator,
          borderTopWidth: StyleSheet.hairlineWidth,
        }}
      >
        {createSpeechSocket && voice.mode ? (
          <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 6 }}>
            <Text style={{ flex: 1, color: colors.textSecondary, fontSize: 13 }}>录音时将音频发到服务器转写</Text>
            <XGUISwitch accessibilityLabel="在线语音转写" value={speechEnabled} disabled={interactionDisabled} onValueChange={setSpeechEnabled} />
          </View>
        ) : null}
        {replyTarget ? <MessageReplyPreview onClear={onClearReply} target={replyTarget} /> : null}
        <ComposerInputRow
          autoFocus={!suspended && initialMode === "text"}
          value={content}
          inputRef={inputRef}
          disabled={disabled}
          sending={sending}
          selection={pendingSelection}
          onChangeText={handleContentChange}
          onSelectionChange={handleSelectionChange}
          onFocus={() => {
            if (Platform.OS === "ios" && Keyboard.isVisible()) setAccessoryMode(null)
          }}
          onBlur={() => onTypingChange?.(false)}
          onSend={() => void handleSend()}
          recordingActive={voice.interactionActive}
          leading={
            <CompactIconButton
              accessibilityLabel={voice.mode ? "切换到文字输入" : "切换到语音输入"}
              buttonSize={COMPOSER_ICON_BUTTON_SIZE}
              disabled={interactionDisabled}
              icon={voice.mode ? KeyboardIcon : Mic01Icon}
              iconColor={colors.textPrimary}
              iconSize={iconSizes.composer}
              onPress={voice.toggleMode}
            />
          }
          recording={
            voice.mode ? (
              <VoiceRecordButton
                disabled={disabled || upload.preparing}
                elapsedMS={voice.elapsedMS}
                onPressIn={voice.pressIn}
                onPressOut={voice.pressOut}
                screenHeight={windowDimensions.height}
                screenWidth={windowDimensions.width}
                status={voice.status}
              />
            ) : null
          }
          trailing={
            <CompactIconButton
              accessibilityLabel="选择表情"
              buttonSize={COMPOSER_ICON_BUTTON_SIZE}
              disabled={interactionDisabled}
              icon={SmileIcon}
              iconColor={colors.textPrimary}
              iconSize={iconSizes.composer}
              onPress={() => handleAccessoryToggle("emoji")}
            />
          }
          emptyAction={
            <CompactIconButton
              accessibilityLabel="添加图片或附件"
              buttonSize={COMPOSER_ICON_BUTTON_SIZE}
              disabled={interactionDisabled}
              icon={AddCircleIcon}
              iconColor={colors.textPrimary}
              iconSize={iconSizes.composer}
              loading={upload.preparing}
              onPress={() => handleAccessoryToggle("attachments")}
            />
          }
        />
        <ComposerAccessoryPanel
          disabled={interactionDisabled}
          suspended={suspended}
          mode={accessoryMode}
          onKeyboardShow={handleKeyboardShow}
          onCameraPress={() => void handleUploadPick(pickCameraImageMessage)}
          onEmojiPress={handleEmojiPress}
          onFilePress={() => void handleUploadPick(pickFileMessage)}
          onLibraryPress={() => void handleUploadPick(pickLibraryMediaMessage)}
        />
      </View>

      <MentionPickerSheet
        candidates={mentionCandidates}
        onAnimationComplete={handleMentionPickerAnimationComplete}
        onOpenChange={handleMentionPickerOpenChange}
        onSelect={handleMentionSelect}
        onSelectMultiple={handleMultipleMentionSelect}
        open={!suspended && mentionPickerOpen}
        server={server}
      />
      <MediaPermissionSettingsDialog
        kind={suspended ? null : upload.permissionSettingsRequired}
        onCancel={upload.dismissPermissionSettings}
      />
      <MessageUploadDialog
        onCancel={handleUploadCancel}
        onConfirm={() => void handleUploadConfirm()}
        selections={!suspended && upload.selected ? [upload.selected] : []}
        sending={disabled || sending}
      />
      <MessageVoiceGestureOverlay
        transcriptionEnabled={transcriptionEnabled}
        active={!suspended && voice.gestureActive}
        elapsedMS={voice.elapsedMS}
        screenWidth={windowDimensions.width}
        status={voice.status}
        transcript={voice.transcript}
      />
      <MessageVoiceDialog
        transcriptionEnabled={transcriptionEnabled}
        elapsedMS={voice.elapsedMS}
        error={voice.error}
        onCancel={voice.cancel}
        onSendText={() => void voice.sendText()}
        onSendVoice={() => void voice.confirm()}
        open={!suspended && voice.dialogOpen}
        recording={voice.recording}
        sending={disabled}
        status={voice.status}
        transcript={voice.transcript}
        transcriptionError={voice.transcriptionError}
      />
    </>
  )
})

// 在只读阶段沿用输入行的布局，但不挂载输入框、录音器或附件选择器。
export function ComposerEntry({ disabled, onRequest }: {
  disabled: boolean
  onRequest: (mode: ComposerEntryMode) => void
}) {
  const { colors } = useXGUITheme()
  const icon = (mode: ComposerEntryMode, label: string, glyph: IconData) => (
    <CompactIconButton
      accessibilityLabel={label}
      buttonSize={COMPOSER_ICON_BUTTON_SIZE}
      disabled={disabled}
      icon={glyph}
      iconColor={colors.textPrimary}
      iconSize={iconSizes.composer}
      onPress={() => onRequest(mode)}
    />
  )
  return (
    <View style={{ backgroundColor: colors.background1, borderTopColor: colors.separator, borderTopWidth: StyleSheet.hairlineWidth }}>
      <ComposerInputRow
        value=""
        disabled={disabled}
        sending={false}
        leading={icon("voice", "切换到语音输入", Mic01Icon)}
        trailing={icon("emoji", "选择表情", SmileIcon)}
        emptyAction={icon("attachments", "添加图片或附件", AddCircleIcon)}
        entry={
          <Pressable accessibilityRole="button" accessibilityLabel="发消息，当前只读" disabled={disabled}
            onPress={() => onRequest("text")} style={{ flex: 1, justifyContent: "center", paddingHorizontal: COMPOSER_INPUT_HORIZONTAL_PADDING }}>
            <Text numberOfLines={1} style={{ color: colors.textPlaceholder, fontSize: 15, lineHeight: COMPOSER_LINE_HEIGHT }}>发消息</Text>
          </Pressable>
        }
      />
    </View>
  )
}

export function ComposerInputRow({
  entry,
  autoFocus,
  value,
  inputRef,
  disabled,
  sending,
  onChangeText,
  onSelectionChange,
  selection,
  onFocus,
  onBlur,
  onSend,
  leading,
  trailing,
  emptyAction,
  recording,
  recordingActive,
}: {
  value: string
  entry?: React.ReactNode
  autoFocus?: boolean
  inputRef?: React.Ref<NativeTextInput>
  disabled: boolean
  sending: boolean
  onChangeText?: (value: string) => void
  onSelectionChange?: (event: { nativeEvent: { selection: TextSelection } }) => void
  selection?: TextSelection
  onFocus?: () => void
  onBlur?: () => void
  onSend?: () => void
  leading?: React.ReactNode
  trailing?: React.ReactNode
  emptyAction?: React.ReactNode
  recording?: React.ReactNode
  recordingActive?: boolean
}) {
  const { colors } = useXGUITheme()
  const [inputHeight, setInputHeight] = useState(COMPOSER_CONTROL_HEIGHT)
  const canSend = value.trim().length > 0 && !disabled && !sending
  const visibleControlHeight = recording || !value ? COMPOSER_CONTROL_HEIGHT : inputHeight
  const composerPanelHeight = visibleControlHeight + COMPOSER_PANEL_VERTICAL_CHROME
  const inputVerticalPadding = Platform.OS === "ios" ? COMPOSER_TEXT_VERTICAL_CHROME / 2 : 0
  // Toggling scrolling changes UITextView.contentSize on iOS, which can feed
  // back into inputHeight through onContentSizeChange and cause oscillation.
  const inputScrollEnabled = Platform.OS === "ios" || inputHeight >= COMPOSER_MAX_CONTROL_HEIGHT
  function handleInputContentSizeChange(event: {
    nativeEvent: { contentSize: { height: number; width: number } }
  }) {
    // iOS includes the placeholder in an empty UITextView's contentSize.
    // Keep the empty composer at its minimum height regardless of that metric.
    if (value.length === 0) {
      setInputHeight((currentHeight) =>
        currentHeight === COMPOSER_CONTROL_HEIGHT ? currentHeight : COMPOSER_CONTROL_HEIGHT,
      )
      return
    }

    const measuredHeight = Math.ceil(event.nativeEvent.contentSize.height)
    // UITextView contentSize includes its vertical padding. Android keeps the
    // existing zero-padding measurement and needs the control chrome added.
    const measuredControlHeight = measuredHeight + (Platform.OS === "ios" ? 0 : COMPOSER_TEXT_VERTICAL_CHROME)
    const nextHeight = Math.max(
      COMPOSER_CONTROL_HEIGHT,
      Math.min(COMPOSER_MAX_CONTROL_HEIGHT, measuredControlHeight),
    )
    setInputHeight((currentHeight) => (currentHeight === nextHeight ? currentHeight : nextHeight))
  }
  return (
    <View
      style={{
        alignItems: "center",
        flexDirection: "row",
        height: composerPanelHeight,
        paddingBottom: COMPOSER_EXTRA_BOTTOM_PADDING,
        paddingHorizontal: 7,
      }}
    >
      {leading}
      <View
        style={{
          backgroundColor: recordingActive ? colors.brand1 : colors.background2,
          borderRadius: 6,
          flex: 1,
          height: visibleControlHeight,
          marginHorizontal: COMPOSER_INPUT_GAP,
        }}
      >
        {entry ?? recording ?? (
          <XGUIInput
            accessibilityLabel="发消息"
            autoFocus={autoFocus}
            autoCapitalize="sentences"
            disabled={disabled}
            multiline
            onChangeText={onChangeText}
            onContentSizeChange={handleInputContentSizeChange}
            onFocus={onFocus}
            onBlur={onBlur}
            onSelectionChange={onSelectionChange}
            placeholder="发消息"
            ref={inputRef}
            returnKeyType="default"
            scrollEnabled={inputScrollEnabled}
            selection={selection}
            style={{
              fontSize: 15,
              height: visibleControlHeight,
              includeFontPadding: false,
              lineHeight: COMPOSER_LINE_HEIGHT,
              paddingHorizontal: COMPOSER_INPUT_HORIZONTAL_PADDING,
              paddingVertical: inputVerticalPadding,
              textAlignVertical: "center",
            }}
            submitBehavior="newline"
            value={value}
            variant="composer"
          />
        )}
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 2 }}>
        {trailing}
        {!recording && (value.trim().length > 0 || !emptyAction) ? (
          <XGUIButton
            accessibilityLabel="发送消息"
            disabled={!canSend}
            loading={sending}
            onPress={onSend}
            size="mini"
            style={{ height: COMPOSER_ICON_BUTTON_SIZE }}
          >
            <Text
              style={{
                color: colors.textOnColor,
                fontSize: 16,
                fontWeight: "500",
                lineHeight: 22,
              }}
            >
              发送
            </Text>
          </XGUIButton>
        ) : (
          emptyAction
        )}
      </View>
    </View>
  )
}

function clampSelection(selection: TextSelection, valueLength: number) {
  const start = Math.max(0, Math.min(selection.start, valueLength))
  const end = Math.max(start, Math.min(selection.end, valueLength))
  return { end, start }
}
