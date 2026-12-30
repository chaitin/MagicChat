import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEventHandler,
  type KeyboardEvent,
  type RefObject,
  type ReactNode,
} from "react"
import {
  ArrowUp02Icon,
  Attachment01Icon,
  Cancel01Icon,
  Camera01Icon,
  Analytics01Icon,
  ClipboardPasteIcon,
  Copy01Icon,
  Delete02Icon,
  CheckmarkSquare02Icon,
  Image01Icon,
  Loading03Icon,
  Mic01Icon,
  MonitorDotIcon,
  MoreHorizontalIcon,
  Scissor01Icon,
  SmileIcon,
  SquareMIcon,
  SquareStopIcon,
  Video01Icon,
} from "@hugeicons/core-free-icons"
import type { DesktopMessageReplyTarget } from "../../../../shared/account-data"
import { HugeiconsIcon, type HugeiconsIconProps } from "@/components/icons/hugeicons-icon"
import { Button as BeButton } from "@/components/motion/button/base"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Toggle } from "@/components/ui/toggle"
import { formatMentionText, type MentionLabelResolver } from "@/lib/message-mentions"
import { cn } from "@/lib/utils"
import { ExpressionPickerPanel } from "../expression-picker-panel"
import {
  filterMentionCandidates,
  getMentionTrigger,
  type MentionCandidate,
} from "../conversation-mentions"
import { MentionCandidateMenu } from "./mention-candidate-menu"

type ExpressionPanel = (emoji: ReactNode, close: () => void) => ReactNode

export function MessageComposer({
  disabled,
  sending,
  voiceButton,
  expressionPanel,
  screenshotAvailable = true,
  composerRef,
  draft,
  mentionCandidates,
  targetId,
  resolvedTheme,
  replyTarget,
  mentionLabelResolver,
  builtinAssistantName,
  markdownMode,
  takingScreenshot,
  recordingScreen,
  selectingFile,
  sendingFile,
  selectingMedia,
  sendingMedia,
  importingFile,
  onFiles,
  onCancelReply,
  onDraftBlur,
  onDraftChange,
  onInsertMention,
  onDraftFocus,
  onKeyDown,
  onMarkdownChange,
  onRestoreFocus,
  onInsertExpression,
  onSelectFile,
  onScreenshot,
  onRecordScreen,
  onStopScreenRecording,
  onSelectMedia,
  onSelectChoice,
  onSelectChart,
  onSend,
}: {
  disabled?: boolean
  sending?: boolean
  voiceButton?: ReactNode
  expressionPanel?: ExpressionPanel
  screenshotAvailable?: boolean
  composerRef: RefObject<HTMLTextAreaElement | null>
  draft: string
  mentionCandidates: MentionCandidate[]
  targetId: string
  resolvedTheme: "light" | "dark"
  replyTarget: DesktopMessageReplyTarget | null
  mentionLabelResolver: MentionLabelResolver
  builtinAssistantName: string | undefined
  markdownMode: boolean
  takingScreenshot: boolean
  recordingScreen: boolean
  selectingFile: boolean
  sendingFile: boolean
  selectingMedia: "image" | "video" | "recording" | null
  sendingMedia: "image" | "video" | null
  importingFile: boolean
  onFiles: (files: File[]) => void
  onCancelReply: () => void
  onDraftBlur: () => void
  onDraftChange: (value: string) => void
  onInsertMention: (candidate: MentionCandidate, start: number, end: number) => void
  onDraftFocus: () => void
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>
  onMarkdownChange: (pressed: boolean) => void
  onRestoreFocus: () => void
  onInsertExpression: (value: string) => void
  onSelectFile: () => void
  onScreenshot: () => void
  onRecordScreen?: () => void
  onStopScreenRecording?: () => void
  onSelectMedia: (category: "image" | "video") => void
  onSelectChoice: () => void
  onSelectChart: () => void
  onSend: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const mediaBusy = Boolean(selectingMedia || sendingMedia || importingFile)
  const [hasSelection, setHasSelection] = useState(false)
  const selectionRef = useRef({
    start: 0,
    end: 0,
    direction: "none" as "forward" | "backward" | "none",
  })
  const rightClickSelectionRef = useRef<typeof selectionRef.current | null>(null)
  const keepSelectionFocusedRef = useRef(false)
  const { showToast } = useAnimatedToast()
  const dragDepth = useRef(0)
  const menuId = useId()
  const [mentionTrigger, setMentionTrigger] = useState<ReturnType<typeof getMentionTrigger>>(null)
  const [selectedMentionIndex, setSelectedMentionIndex] = useState(0)
  const filteredCandidates = useMemo(
    () => filterMentionCandidates(mentionCandidates, mentionTrigger?.query ?? ""),
    [mentionCandidates, mentionTrigger?.query],
  )
  useEffect(() => {
    if (!draft) setMentionTrigger(null)
  }, [draft])

  function updateMentionTrigger(value: string, cursor: number) {
    setMentionTrigger(mentionCandidates.length ? getMentionTrigger(value, cursor) : null)
    setSelectedMentionIndex(0)
  }

  function insertCandidate(candidate: MentionCandidate) {
    const cursor = composerRef.current?.selectionStart ?? draft.length
    const trigger = getMentionTrigger(draft, cursor)
    if (!trigger) return
    onInsertMention(candidate, trigger.start, cursor)
    setMentionTrigger(null)
    setSelectedMentionIndex(0)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === "Enter" && (event.ctrlKey || event.shiftKey)) {
      event.preventDefault()
      const textarea = event.currentTarget
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      onDraftChange(`${textarea.value.slice(0, start)}\n${textarea.value.slice(end)}`)
      setMentionTrigger(null)
      setSelectedMentionIndex(0)
      requestAnimationFrame(() => textarea.setSelectionRange(start + 1, start + 1))
      return
    }
    if (mentionTrigger && event.key === "Escape") {
      event.preventDefault()
      setMentionTrigger(null)
      return
    }
    if (mentionTrigger && filteredCandidates.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        setSelectedMentionIndex(
          (current) =>
            (current + (event.key === "ArrowDown" ? 1 : -1) + filteredCandidates.length) %
            filteredCandidates.length,
        )
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        insertCandidate(
          filteredCandidates[Math.min(selectedMentionIndex, filteredCandidates.length - 1)],
        )
        return
      }
    }
    onKeyDown(event)
  }

  function enterFile(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return
    dragDepth.current += 1
    setDragging(true)
  }

  function leaveFile(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }

  function dropFile(event: DragEvent<HTMLElement>) {
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (!importingFile) onFiles(files)
  }

  function editSelection(action: "copy" | "cut" | "paste" | "delete") {
    requestAnimationFrame(() => {
      const textarea = composerRef.current
      if (!textarea) return
      const { start, end, direction } = selectionRef.current
      textarea.focus()
      textarea.setSelectionRange(start, end, direction)
      if (!window.desktop?.editComposer) return
      void window.desktop.editComposer(action).then((result) => {
        if (!result.ok) showToast({ status: "error", title: result.error.message })
      })
    })
  }

  function pasteFile(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files)
    if (!files.length) {
      for (const item of event.clipboardData.items) {
        if (item.kind === "file") {
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
    }
    if (!files.length) return
    event.preventDefault()
    if (!importingFile) onFiles(files)
  }

  return (
    <footer className="relative flex shrink-0 flex-col gap-2 bg-card px-4 pt-1 pb-4">
      {replyTarget && (
        <div className="flex min-h-11 items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium">回复 {replyTarget.author}</div>
            <div className="truncate text-xs text-muted-foreground">
              {formatMentionText(replyTarget.summary, mentionLabelResolver)}
            </div>
          </div>
          <BeButton
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 shrink-0"
            aria-label="取消回复"
            title="取消回复"
            onClick={onCancelReply}
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-4" aria-hidden />
          </BeButton>
        </div>
      )}
      <InputGroup
        className="bg-background"
        onDragEnter={enterFile}
        onDragLeave={leaveFile}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return
          event.preventDefault()
          event.dataTransfer.dropEffect = "copy"
        }}
        onDrop={dropFile}
      >
        <ContextMenu
          modal={false}
          onOpenChange={(open) => {
            if (!open || !keepSelectionFocusedRef.current) return
            requestAnimationFrame(() => {
              const textarea = composerRef.current
              if (!textarea) return
              const { start, end, direction } = selectionRef.current
              textarea.focus({ preventScroll: true })
              textarea.setSelectionRange(start, end, direction)
            })
          }}
        >
          <ContextMenuTrigger asChild>
            <InputGroupTextarea
              data-slot="input-group-control"
              ref={composerRef}
              aria-label="输入消息"
              disabled={disabled}
              maxLength={100000}
              value={draft}
              role="combobox"
              aria-expanded={Boolean(mentionTrigger && filteredCandidates.length)}
              aria-controls={mentionTrigger && filteredCandidates.length ? menuId : undefined}
              aria-autocomplete="list"
              placeholder={`${markdownMode ? "输入 Markdown 消息" : "输入消息"}${builtinAssistantName ? `，可以 @${builtinAssistantName} 来请求 AI 的帮助` : ""}`}
              className={cn("max-h-48 min-h-24 select-text", markdownMode && "font-mono")}
              onBlur={() => {
                setMentionTrigger(null)
                onDraftBlur()
              }}
              onChange={(event) => {
                onDraftChange(event.target.value)
                updateMentionTrigger(event.target.value, event.target.selectionStart)
              }}
              onPointerDownCapture={(event) => {
                rightClickSelectionRef.current = null
                if (event.button !== 2) return
                const textarea = event.currentTarget
                if (textarea.selectionStart === textarea.selectionEnd) return
                rightClickSelectionRef.current = {
                  start: textarea.selectionStart,
                  end: textarea.selectionEnd,
                  direction: textarea.selectionDirection,
                }
                event.preventDefault()
              }}
              onContextMenu={(event) => {
                const textarea = event.currentTarget
                keepSelectionFocusedRef.current = rightClickSelectionRef.current !== null
                const selection = rightClickSelectionRef.current ?? {
                  start: textarea.selectionStart,
                  end: textarea.selectionEnd,
                  direction: textarea.selectionDirection,
                }
                rightClickSelectionRef.current = null
                textarea.setSelectionRange(selection.start, selection.end, selection.direction)
                selectionRef.current = selection
                setHasSelection(selection.start !== selection.end)
              }}
              onFocus={onDraftFocus}
              onKeyDown={handleKeyDown}
              onSelect={(event) =>
                updateMentionTrigger(event.currentTarget.value, event.currentTarget.selectionStart)
              }
              onPaste={pasteFile}
            />
          </ContextMenuTrigger>
          <ContextMenuContent
            onFocusOutside={(event) => {
              if (keepSelectionFocusedRef.current) event.preventDefault()
            }}
          >
            <ContextMenuItem disabled={!hasSelection} onSelect={() => editSelection("copy")}>
              <HugeiconsIcon icon={Copy01Icon} aria-hidden />
              复制
            </ContextMenuItem>
            <ContextMenuItem disabled={!hasSelection} onSelect={() => editSelection("cut")}>
              <HugeiconsIcon icon={Scissor01Icon} aria-hidden />
              剪切
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => editSelection("paste")}>
              <HugeiconsIcon icon={ClipboardPasteIcon} aria-hidden />
              粘贴
            </ContextMenuItem>
            <ContextMenuItem disabled={!hasSelection} onSelect={() => editSelection("delete")}>
              <HugeiconsIcon icon={Delete02Icon} aria-hidden />
              删除
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <InputGroupAddon align="block-end" className="justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Toggle
              type="button"
              size="sm"
              className="size-8 p-0 aria-pressed:text-xgui-brand"
              pressed={markdownMode}
              aria-label="支持 Markdown"
              title="支持 Markdown"
              onPressedChange={onMarkdownChange}
            >
              <HugeiconsIcon icon={SquareMIcon} className="size-4" aria-hidden />
            </Toggle>
            <ComposerExpressionPicker
              panel={expressionPanel}
              onSelect={onInsertExpression}
              onRestoreFocus={onRestoreFocus}
            />
            <ComposerButton
              label={selectingFile ? "正在选择文件" : "上传文件"}
              icon={selectingFile ? Loading03Icon : Attachment01Icon}
              disabled={selectingFile || sendingFile || importingFile}
              loading={selectingFile}
              onClick={onSelectFile}
            />
            {screenshotAvailable && (
              <ComposerButton
                label={takingScreenshot ? "正在截图" : "截图"}
                icon={takingScreenshot ? Loading03Icon : Camera01Icon}
                disabled={takingScreenshot || recordingScreen}
                loading={takingScreenshot}
                onClick={onScreenshot}
              />
            )}
            {onStopScreenRecording && (
              <BeButton
                type="button"
                size="sm"
                variant="destructive"
                className="shrink-0 gap-1 px-2"
                title="停止录屏并预览，不会自动发送"
                onClick={onStopScreenRecording}
              >
                <HugeiconsIcon icon={SquareStopIcon} aria-hidden />
                停止录屏
              </BeButton>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <BeButton
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="更多发送选项"
                  title="更多发送选项"
                >
                  <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden />
                </BeButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                className="min-w-40"
                onClick={(event) => event.stopPropagation()}
                onCloseAutoFocus={(event) => {
                  if (document.activeElement?.closest('[role="dialog"]')) event.preventDefault()
                }}
              >
                <DropdownMenuItem disabled={mediaBusy} onSelect={() => onSelectMedia("image")}>
                  <HugeiconsIcon
                    icon={selectingMedia === "image" ? Loading03Icon : Image01Icon}
                    className={cn(selectingMedia === "image" && "animate-spin")}
                    aria-hidden
                  />
                  {selectingMedia === "image" ? "正在读取图片" : "发送图片"}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={mediaBusy} onSelect={() => onSelectMedia("video")}>
                  <HugeiconsIcon
                    icon={selectingMedia === "video" ? Loading03Icon : Video01Icon}
                    className={cn(selectingMedia === "video" && "animate-spin")}
                    aria-hidden
                  />
                  {selectingMedia === "video" ? "正在选择视频" : "发送视频"}
                </DropdownMenuItem>
                {onRecordScreen && !onStopScreenRecording && (
                  <DropdownMenuItem
                    title="录屏（无声，可另存或发送）"
                    disabled={
                      takingScreenshot ||
                      recordingScreen ||
                      selectingFile ||
                      sendingFile ||
                      mediaBusy
                    }
                    onSelect={onRecordScreen}
                  >
                    <HugeiconsIcon
                      icon={recordingScreen ? Loading03Icon : MonitorDotIcon}
                      className={cn(recordingScreen && "animate-spin")}
                      aria-hidden
                    />
                    {recordingScreen ? "正在准备、保存或预览录屏" : "录制屏幕"}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onSelectChoice}>
                  <HugeiconsIcon icon={CheckmarkSquare02Icon} aria-hidden />
                  选择消息
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onSelectChart}>
                  <HugeiconsIcon icon={Analytics01Icon} aria-hidden />
                  图表消息
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {voiceButton ?? <ComposerButton label="语音输入" icon={Mic01Icon} />}
            <BeButton
              type="button"
              aria-label="发送消息"
              className="gap-1 bg-xgui-brand pr-4 pl-3 text-background hover:bg-xgui-brand-4 hover:text-background active:bg-xgui-brand-5"
              size="sm"
              variant="primary"
              disabled={!draft.trim() || sending || disabled}
              onClick={onSend}
            >
              <HugeiconsIcon icon={ArrowUp02Icon} className="size-4" aria-hidden />
              发送
            </BeButton>
          </div>
        </InputGroupAddon>
        {dragging && (
          <div
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-xgui-brand bg-card/90 text-sm text-xgui-brand"
            aria-hidden
          >
            松开发送文件
          </div>
        )}
      </InputGroup>
      {mentionTrigger && filteredCandidates.length > 0 && (
        <MentionCandidateMenu
          id={menuId}
          candidates={filteredCandidates}
          selectedIndex={Math.min(selectedMentionIndex, filteredCandidates.length - 1)}
          targetId={targetId}
          theme={resolvedTheme}
          onSelect={insertCandidate}
        />
      )}
    </footer>
  )
}

function ComposerExpressionPicker({
  panel,
  onSelect,
  onRestoreFocus,
}: {
  panel?: ExpressionPanel
  onSelect: (value: string) => void
  onRestoreFocus: () => void
}) {
  const [open, setOpen] = useState(false)

  function select(value: string) {
    setOpen(false)
    onSelect(value)
  }
  const emoji = <ExpressionPickerPanel onSelect={select} />

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <BeButton aria-label="选择表情" title="选择表情" size="icon" variant="ghost">
          <HugeiconsIcon icon={SmileIcon} aria-hidden />
        </BeButton>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        aria-label="选择表情"
        sideOffset={8}
        collisionPadding={12}
        onClick={(event) => event.stopPropagation()}
        className={
          panel
            ? "w-[20.125rem] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl p-0 shadow-lg"
            : "w-auto p-3"
        }
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onRestoreFocus()
        }}
      >
        {panel ? panel(emoji, () => setOpen(false)) : emoji}
      </PopoverContent>
    </Popover>
  )
}

export function ComposerButton({
  label,
  icon,
  disabled,
  loading = false,
  onClick,
}: {
  label: string
  icon: HugeiconsIconProps["icon"]
  disabled?: boolean
  loading?: boolean
  onClick?: () => void
}) {
  return (
    <BeButton
      type="button"
      aria-label={label}
      title={label}
      size="icon"
      variant="ghost"
      disabled={disabled}
      onClick={onClick}
    >
      <HugeiconsIcon icon={icon} className={cn(loading && "animate-spin")} aria-hidden />
    </BeButton>
  )
}
