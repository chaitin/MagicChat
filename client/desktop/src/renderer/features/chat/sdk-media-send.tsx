import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react"
import { Mic01Icon } from "@hugeicons/core-free-icons"
import { Loader } from "@/components/motion/loader"
import { Button as BeButton } from "@/components/motion/button/base"
import { captureTranscript, type Transcript } from "./sdk-voice"
import { ComposerButton, type MessageComposer } from "./components/message-composer"
import { SendFileMessageDialog } from "./send-file-message-dialog"
import { SendMediaMessageDialog } from "./send-media-message-dialog"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import type { AuthResult } from "../../../shared/auth"
import type { ScreenCaptureState } from "../../../shared/desktop"
import type { ChatTarget, DraftProjection } from "../../../shared/sdk-compose"
import type { MediaSelection, SdkMediaBridge } from "../../../shared/sdk-media"
import { fileSize } from "./sdk-attachment"
import { prepareChatImage } from "../../../../../shared/sticker-image-processing"
import { messageLengthError } from "../../../shared/message-mentions"

async function unwrap<T>(result: Promise<AuthResult<T>>) {
  const reply = await result.catch(() => {
    throw Error("未收到操作结果，请先核对记录，不要重复提交")
  })
  if (!reply.ok) throw Error(reply.error.message)
  return reply.data
}

// 只在用户明确点击后申请音频，不申请摄像头，不用系统截图或麦克风模拟语音文件。
async function voice(
  api: SdkMediaBridge,
  target: ChatTarget,
  signal: AbortSignal,
  started: (stop: () => void) => void,
  update: (result: Transcript) => void,
) {
  const mimeType = "audio/webm;codecs=opus"
  if (!MediaRecorder.isTypeSupported(mimeType)) throw Error("当前设备不支持语音录制")
  const token = await unwrap(api.microphone(target))
  if (!token) throw Error("无法启用麦克风，请检查录音权限")
  if (signal.aborted) return null
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
  const close = () => stream.getTracks().forEach((track) => track.stop())
  signal.addEventListener("abort", close, { once: true })
  let timer: number | undefined
  try {
    if (signal.aborted) return null
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 })
    const finishTranscript = await captureTranscript(api, target, token, stream, signal, update)
    if (signal.aborted) return null
    const chunks: Blob[] = []
    const stop = () => {
      if (recorder.state !== "inactive") recorder.stop()
      close()
    }
    const done = new Promise<void>((resolve, reject) => {
      recorder.ondataavailable = (event) => chunks.push(event.data)
      recorder.onstop = () => resolve()
      recorder.onerror = () => reject(Error("录音中断，请重试"))
    })
    const begin = performance.now()
    recorder.start()
    started(stop)
    signal.addEventListener("abort", stop, { once: true })
    timer = window.setTimeout(stop, 60000)
    try {
      await done
    } finally {
      signal.removeEventListener("abort", stop)
    }
    close()
    if (signal.aborted) return null
    finishTranscript?.()
    const durationMs = Math.max(1, Math.min(60000, Math.round(performance.now() - begin)))
    const clip = new Blob(chunks, { type: "audio/webm" })
    if (!clip.size || clip.size > 1024 ** 2) throw Error("录音为空或超过 1 MiB")
    const bytes = await clip.arrayBuffer()
    return signal.aborted
      ? null
      : unwrap(api.importBytes({ ...target, bytes, name: "语音.webm", durationMs }))
  } finally {
    signal.removeEventListener("abort", close)
    window.clearTimeout(timer)
    close()
  }
}

type Props = {
  onAccepted: () => void
  onInsertTranscript: (text: string) => boolean
  theme: "light" | "dark"
  candidates: ComponentProps<typeof MessageComposer>["mentionCandidates"]
  clearReply: () => void
  target: ChatTarget
  draft: DraftProjection
  room: string
  children: (
    props: Pick<
      ComponentProps<typeof MessageComposer>,
      | "takingScreenshot"
      | "recordingScreen"
      | "selectingFile"
      | "sendingFile"
      | "selectingMedia"
      | "sendingMedia"
      | "importingFile"
      | "onFiles"
      | "onSelectFile"
      | "onSelectMedia"
      | "onScreenshot"
      | "onRecordScreen"
      | "onStopScreenRecording"
      | "voiceButton"
      | "screenshotAvailable"
    >,
  ) => ReactNode
  api: SdkMediaBridge
}
export function MediaSend({
  onAccepted,
  onInsertTranscript,
  target,
  draft,
  room,
  children,
  api,
  clearReply,
  theme,
  candidates,
}: Props) {
  const { showToast } = useAnimatedToast()
  const [selection, setSelection] = useState<MediaSelection | null>(null)
  const [error, setError] = useState("")
  const [caption, setCaption] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [saved, setSaved] = useState(false)
  const [liveVoice, setLiveVoice] = useState(false)
  const [transcript, setTranscript] = useState<Transcript>({ state: "partial", text: "" })
  const reviewingVoice = useRef<AbortController | null>(null)
  const [cap, setCap] = useState({ screenshot: false, recording: false })
  const [capture, setCapture] = useState<ScreenCaptureState>()
  const selected = useRef<MediaSelection | null>(null)
  const original = useRef<MediaSelection | null>(null)
  const job = useRef<AbortController | null>(null)
  const stopVoice = useRef<(() => void) | undefined>(undefined)
  const sending = useRef(false)
  const disabled = busy || draft.loading || draft.submitting || !!draft.review
  function discard(value: MediaSelection) {
    void api.discard({ ...target, token: value.token }).catch(() => {})
  }
  function releaseOriginal() {
    if (original.current) discard(original.current)
    original.current = null
  }
  function clearTranscript() {
    reviewingVoice.current?.abort()
    reviewingVoice.current = null
    setTranscript({ state: "partial", text: "" })
  }
  function dismiss() {
    if (sending.current) return
    clearTranscript()
    if (selected.current) discard(selected.current)
    releaseOriginal()
    selected.current = null
    setSelection(null)
    setCaption("")
    setUncertain(false)
    setSaved(false)
    setError("")
  }
  function recordScreen() {
    void prepare(() => unwrap(api.record(target)), "录屏失败")
  }
  const onRecordShortcut = useEffectEvent((source: ChatTarget) => {
    if (
      source.targetId !== target.targetId ||
      source.viewId !== target.viewId ||
      source.conversationId !== target.conversationId ||
      source.requestId !== target.requestId
    )
      return
    // 快捷键由 Main 按当前会话和原生能力派发。设置、表情等弹层不是录屏互斥条件。
    if (disabled || job.current || selected.current) {
      showToast({ status: "warning", title: "请先完成当前录音或附件操作，再开始录屏" })
      return
    }
    recordScreen()
  })
  useEffect(() => {
    let live = true
    void api
      .capabilities()
      .then((result) => {
        if (live && result.ok) setCap(result.data)
      })
      .catch(() => {})
    const captureEvents = api.onCapture((value) => {
      if (!live) return
      setCap({ screenshot: true, recording: value.recordingAvailable })
      setCapture(value)
    })
    const offShortcut = api.onRecordShortcut((source) => {
      if (live) onRecordShortcut(source)
    })
    const interrupt = api.onInterrupt(() => {
      job.current?.abort()
      dismiss()
    })
    return () => {
      live = false
      captureEvents()
      offShortcut()
      interrupt()
      job.current?.abort()
      job.current = null
      reviewingVoice.current?.abort()
      if (selected.current && !sending.current) discard(selected.current)
      releaseOriginal()
    }
  }, [api, target])
  async function prepare(
    pick: (signal: AbortSignal) => Promise<MediaSelection | null>,
    failureTitle = "选择附件失败",
  ) {
    if (disabled || job.current || selected.current) return
    const task = (job.current = new AbortController())
    setBusy(true)
    setError("")
    setTranscript({ state: "partial", text: "" })
    try {
      let value = await pick(task.signal)
      if (!value) return
      if (value.kind === "image" && !task.signal.aborted) {
        const { imageSource, ...source } = value
        try {
          if (!imageSource) throw Error("未能读取图片，请重新选择")
          const prepared = await prepareChatImage(imageSource)
          task.signal.throwIfAborted()
          value = source
          // 原图不合规时，使用主进程重新校验并签发的成品令牌预览、发送。
          if (prepared) {
            const bytes = await prepared.arrayBuffer()
            task.signal.throwIfAborted()
            const converted = await unwrap(
              api.importBytes({ ...target, bytes, name: "image.webp" }),
            )
            if (task.signal.aborted || converted.kind !== "image") {
              discard(converted)
              throw Error("图片处理已中断")
            }
            original.current = source
            value = {
              ...converted,
              imageSource: undefined,
              canSaveOriginal: source.canSaveOriginal,
            }
          }
        } catch (reason) {
          discard(source)
          throw reason
        }
      }
      if (task.signal.aborted) {
        discard(value)
        return
      }
      selected.current = value
      if (value.kind === "voice") reviewingVoice.current = task
      setSelection(value)
    } catch (reason) {
      if (!task.signal.aborted)
        showToast({
          status: "error",
          title: failureTitle,
          description: reason instanceof Error ? reason.message : undefined,
        })
    } finally {
      if (reviewingVoice.current !== task) task.abort()
      if (job.current === task) {
        job.current = null
        stopVoice.current = undefined
        setBusy(false)
        setLiveVoice(false)
      }
    }
  }
  function importFiles(files: File[]) {
    if (files.length !== 1) {
      showToast({ status: "error", title: "每次请选择一个文件" })
      return
    }
    const file = files[0]
    void prepare(async (signal) => {
      if (file.size > 20 * 1024 ** 2) throw Error("超过 20 MiB，请改用工具栏的文件或视频选择器")
      const bytes = await file.arrayBuffer()
      return signal.aborted ? null : unwrap(api.importBytes({ ...target, name: file.name, bytes }))
    })
  }
  async function saveOriginal() {
    if (!selection || busy) return
    setBusy(true)
    try {
      if (
        await unwrap(
          api.saveOriginal({ ...target, token: original.current?.token ?? selection.token }),
        )
      )
        setSaved(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法另存原件")
    } finally {
      setBusy(false)
    }
  }
  async function submit(description = caption) {
    if (!selection || sending.current || disabled || uncertain) return
    const lengthError = messageLengthError(description)
    if (lengthError) return setError(lengthError)
    sending.current = true
    setBusy(true)
    setError("")
    try {
      const reply = await api.send({
        ...target,
        token: selection.token,
        snapshotId: draft.snapshotId,
        caption: description.trim() || undefined,
      })
      if (!reply.ok) {
        setUncertain(reply.error.code !== "media_not_accepted")
        setError(reply.error.message)
        return
      }
      selected.current = null
      releaseOriginal()
      clearTranscript()
      setSelection(null)
      setCaption("")
      setSaved(false)
      onAccepted()
    } catch {
      setUncertain(true)
      setError("未收到受理结果，请核对聊天记录和待发队列，不要重复发送")
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  if (draft.review && !selection) return null
  const protect = !!selection?.canSaveOriginal && !!error && !saved
  const isVoice = selection?.kind === "voice"
  const transcribing = transcript.state === "partial"
  // 原确认框只展示 SDK 给出的内存元数据和短期预览。录屏及未确认结果保留原件保护流程。
  const normal = !error && !uncertain && !draft.review && !selection?.recording
  const close = (open: boolean) => {
    if (!open && !busy) dismiss()
  }
  return (
    <>
      {liveVoice && (
        <p className="mx-4 line-clamp-2 break-words text-sm text-muted-foreground" role="status">
          {transcript.state === "failed"
            ? "暂时无法转录，仍可录制语音"
            : transcript.text || "正在听，请说话…"}
        </p>
      )}
      {children({
        takingScreenshot: capture?.busy === "screenshot",
        recordingScreen: capture?.busy === "recording",
        screenshotAvailable: cap.screenshot,
        selectingFile: false,
        sendingFile: disabled,
        selectingMedia: null,
        sendingMedia: null,
        importingFile: disabled,
        onFiles: importFiles,
        onSelectFile: () => void prepare(() => unwrap(api.choose({ ...target, kind: "file" }))),
        onSelectMedia: (kind) => void prepare(() => unwrap(api.choose({ ...target, kind }))),
        onScreenshot: () => void prepare(() => unwrap(api.capture(target)), "启动截图失败"),
        onRecordScreen: cap.recording ? recordScreen : undefined,
        onStopScreenRecording: capture?.stopToken
          ? () => {
              const task = job.current
              void unwrap(api.stop({ ...target, token: capture.stopToken! })).catch(() => {
                if (task === job.current && !task?.signal.aborted)
                  showToast({ status: "error", title: "未能停止录屏" })
              })
            }
          : undefined,
        voiceButton: liveVoice ? (
          <BeButton
            type="button"
            size="sm"
            variant="primary"
            className="gap-1.5 bg-xgui-brand text-background hover:bg-xgui-brand-4 hover:text-background active:bg-xgui-brand-5"
            title="点击停止录音并试听"
            aria-label="正在录音"
            aria-pressed="true"
            onClick={() => stopVoice.current?.()}
          >
            <Loader size={16} label="正在录音" className="text-current" />
            正在录音
          </BeButton>
        ) : (
          <ComposerButton
            icon={Mic01Icon}
            label="语音输入"
            disabled={disabled}
            onClick={() =>
              void prepare(
                (signal) =>
                  voice(
                    api,
                    target,
                    signal,
                    (stop) => {
                      stopVoice.current = stop
                      setLiveVoice(true)
                    },
                    setTranscript,
                  ),
                "录音失败",
              )
            }
          />
        ),
      })}
      {selection && normal && selection.kind === "file" ? (
        <SendFileMessageDialog
          open
          file={selection}
          conversationName={room}
          sending={disabled}
          onOpenChange={close}
          onConfirm={() => void submit()}
        />
      ) : selection &&
        normal &&
        selection.preview &&
        (selection.kind === "image" || selection.kind === "video") ? (
        <SendMediaMessageDialog
          open
          targetId={target.targetId}
          resolvedTheme={theme}
          mentionCandidates={candidates}
          category={selection.kind}
          caption={caption}
          conversationName={room}
          resourceUrl={selection.preview}
          sending={disabled}
          onCaptionChange={setCaption}
          onConfirm={(value) => void submit(value)}
          onOpenChange={close}
        />
      ) : (
        selection && (
          <Dialog
            open
            onOpenChange={(next) => {
              if (!next && !busy && !protect) dismiss()
            }}
          >
            <DialogContent
              className="sm:max-w-md"
              showCloseButton={!isVoice && !busy && !protect}
              {...(isVoice && { "aria-describedby": undefined })}
            >
              <DialogHeader>
                <DialogTitle>{isVoice ? "录音" : "发送到「" + room + "」"}</DialogTitle>
                {!isVoice && (
                  <DialogDescription className="break-all">
                    {selection.name} · {fileSize(selection.sizeBytes)}
                  </DialogDescription>
                )}
              </DialogHeader>
              {isVoice && (
                <div className="grid min-w-0 gap-4">
                  <audio
                    aria-label="试听录音"
                    className="h-10 w-full"
                    controls
                    controlsList="nodownload"
                    preload="metadata"
                    src={selection.preview}
                  />
                  <div className="grid gap-2">
                    <h3 className="text-sm font-medium">转录文字</h3>
                    <div className="max-h-44 min-h-20 overflow-y-auto rounded-lg bg-muted/50 p-3 whitespace-pre-wrap break-words select-text">
                      {transcript.text ||
                        (transcribing
                          ? "正在转录…"
                          : transcript.state === "failed"
                            ? "转录暂时不可用，仍可发送语音。"
                            : "未识别到文字")}
                    </div>
                    {transcript.text && transcribing && (
                      <p className="text-xs text-muted-foreground">正在完成转录…</p>
                    )}
                    {transcript.text && transcript.state === "failed" && (
                      <p className="text-xs text-muted-foreground">
                        转录中断，仅保留已识别的文字。
                      </p>
                    )}
                  </div>
                </div>
              )}
              {selection.preview && selection.kind === "image" && (
                <img
                  className="mx-auto max-h-56 max-w-full rounded-lg"
                  src={selection.preview}
                  alt="待发送图片"
                  draggable={false}
                />
              )}
              {selection.preview && selection.kind === "video" && (
                <video
                  className="max-h-56 w-full rounded-lg bg-black"
                  src={selection.preview}
                  controls
                  controlsList="nodownload"
                  preload="metadata"
                />
              )}
              {selection.preview && !isVoice && (
                <Textarea
                  value={caption}
                  onChange={(event) => setCaption(event.target.value)}
                  aria-label="附件说明"
                  maxLength={100000}
                  disabled={busy || uncertain}
                  placeholder="添加说明（可选）"
                />
              )}
              {(!isVoice || draft.content.replyTarget) && (
                <p className="text-xs text-muted-foreground">
                  {draft.content.replyTarget && "本次会引用已选择的消息。"}
                  {!isVoice && "文字草稿不会一起发送。"}
                </p>
              )}
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
              {saved && (
                <p role="status" className="text-xs">
                  已另存原件
                </p>
              )}
              {error && !uncertain && draft.content.replyTarget && (
                <Button disabled={disabled} variant="outline" onClick={clearReply}>
                  取消引用
                </Button>
              )}
              <DialogFooter>
                {selection.canSaveOriginal && (!isVoice || error) && (
                  <Button variant="outline" disabled={busy} onClick={() => void saveOriginal()}>
                    另存原件
                  </Button>
                )}
                <Button variant="outline" disabled={busy} onClick={dismiss}>
                  {protect ? "放弃原件" : uncertain ? "返回核对" : "取消"}
                </Button>
                {isVoice && !uncertain && (
                  <Button
                    variant="outline"
                    disabled={
                      disabled || draft.preserveText || transcribing || !transcript.text.trim()
                    }
                    onClick={() => {
                      if (onInsertTranscript(transcript.text)) dismiss()
                    }}
                  >
                    发送文字
                  </Button>
                )}
                {!uncertain && (
                  <Button disabled={disabled} onClick={() => void submit()}>
                    {busy ? "正在暂存…" : isVoice ? "发送语音" : "确认发送"}
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )
      )}
    </>
  )
}
