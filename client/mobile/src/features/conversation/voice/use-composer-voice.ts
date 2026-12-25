import { useXGUIToast } from "@/xgui"
import { ImpactFeedbackStyle, impactAsync } from "expo-haptics"
import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { AppState, Keyboard } from "react-native"

import type { PreparedClientVoiceMessage } from "@/data/messages/message-upload"
import { useVoiceMessageRecorder } from "@/features/conversation/voice/use-voice-message-recorder"
import type { ASRSocket } from "@/realtime/asr-realtime-client"
import type { VoiceAction } from "./voice-gesture"

export function useComposerVoice({
  suspended = false,
  initialVoiceMode = false,
  createSpeechSocket,
  transcriptionEnabled,
  disabled,
  onBeforeModeToggle,
  onReturnToText,
  onTranscriptReady,
  onSendVoice,
  serverUrl,
}: {
  transcriptionEnabled: boolean
  initialVoiceMode?: boolean
  suspended?: boolean
  createSpeechSocket?: () => ASRSocket
  disabled: boolean
  onBeforeModeToggle: () => void
  onReturnToText: () => void
  onTranscriptReady: (content: string) => void
  onSendVoice: (recording: PreparedClientVoiceMessage) => Promise<boolean>
  serverUrl: string
}) {
  const toast = useXGUIToast()
  const [transcript, setTranscript] = useState("")
  const [mode, setMode] = useState(initialVoiceMode)
  const [target, setTarget] = useState<VoiceAction | null>(null)
  const [waitingForText, setWaitingForText] = useState(false)
  // 到达录音时长上限只会停止采集。只有真实松手才允许提交，且每次只能消费一次。
  const gesture = useRef<{ released: boolean } | null>(null)
  const clearGesture = useCallback(() => {
    gesture.current = null
    setTarget(null)
    setWaitingForText(false)
    setTranscript("")
  }, [])
  const recorder = useVoiceMessageRecorder({
    createSpeechSocket,
    transcriptionEnabled,
    onTranscript: setTranscript,
    serverUrl,
    onError(message) {
      clearGesture()
      toast.show({ message: "无法录音：" + message, modal: false, type: "text", duration: 1_000 })
    },
  })
  const { resetRecording, status } = recorder
  const interactionActive = target !== null || status !== "idle"
  const interactionDisabled = disabled || interactionActive

  const cancel = useCallback(() => {
    clearGesture()
    resetRecording()
  }, [clearGesture, resetRecording])

  useLayoutEffect(() => {
    if (!mode || suspended || disabled) return
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancel()
    })
    return () => {
      sub.remove()
      cancel()
    }
  }, [mode, suspended, disabled, cancel])

  const leaveMode = useCallback(() => {
    cancel()
    setMode(false)
  }, [cancel])

  function toggleMode() {
    if (interactionDisabled) return
    onBeforeModeToggle()
    if (!mode) {
      setMode(true)
      Keyboard.dismiss()
      void recorder.prepareRecording()
    } else {
      leaveMode()
      onReturnToText()
    }
  }

  function pressIn() {
    if (suspended || interactionDisabled || !mode || gesture.current || AppState.currentState !== "active") return
    gesture.current = { released: false }
    setTarget("voice")
    setTranscript("")
    void impactAsync(ImpactFeedbackStyle.Medium).catch(() => {})
    void recorder.startRecording()
  }

  function move(action: VoiceAction) {
    if (gesture.current && !gesture.current.released) setTarget(action)
  }

  async function release(action: VoiceAction) {
    const current = gesture.current
    if (!current || current.released) return
    current.released = true
    if (action === "cancel" || disabled || suspended || !mode || AppState.currentState !== "active") {
      cancel()
      return
    }
    setTarget(null)
    const result = recorder.finishRecording(action)
    if (!result) {
      cancel()
      toast.show({ message: "录音时间太短，请重新录制", modal: false, type: "text", duration: 1_000 })
      return
    }
    setWaitingForText(action === "text")
    const recording = await result
    if (!recording) return
    if (gesture.current !== current || AppState.currentState !== "active") {
      recording.cleanup()
      if (gesture.current === current) cancel()
      return
    }
    if (action === "text") {
      const text = recording.transcript
      const error = recorder.transcriptionError()
      recording.cleanup()
      cancel()
      if (text) {
        setMode(false)
        onTranscriptReady(text)
      } else {
        toast.show({ message: error || "未识别到文字，请重试", modal: false, type: "text", duration: 1_500 })
      }
      return
    }
    // 受理完成前临时文件由提交方持有。成功后 SDK 入队流程负责清理，失败不重放。
    try {
      if (!(await onSendVoice(recording))) recording.cleanup()
    } catch {
      recording.cleanup()
      toast.show({ message: "语音发送结果未确认，请检查会话记录", modal: false, type: "error" })
    } finally {
      if (gesture.current === current) cancel()
    }
  }

  return {
    interactionActive,
    interactionDisabled,
    leaveMode,
    mode,
    move,
    pressIn,
    release,
    status,
    target,
    toggleMode,
    transcript,
    waitingForText,
  }
}
