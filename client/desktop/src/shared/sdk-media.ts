import type { AuthResult } from "./auth"
import type { ChatTarget } from "./sdk-compose"
import type { ReadScope } from "./sdk-chat"
import type { ScreenCaptureState } from "./desktop"

export type MediaKind = "image" | "video" | "file" | "voice"
export type MediaItem = {
  key: string
  kind: MediaKind
  name: string
  sizeBytes?: number
  durationMs?: number
  width?: number
  height?: number
  caption?: string
  captionType?: "text" | "markdown"
  transcript?: string
}
export type MediaSelection = {
  /** 仅限已核对文件身份的图片，用于发送前解码和缩放。 */
  imageSource?: ArrayBuffer
  canSaveOriginal?: boolean
  recording?: boolean
  token: string
  name: string
  sizeBytes: number
  kind: MediaKind
  preview?: string
}
export type MediaOpen = ReadScope & { key: string; requestId: string }
export type MediaLease = { token: string; url: string; contentType: string; sizeBytes: number }
export type MediaInput = ChatTarget & { token: string; snapshotId: string; caption?: string }
export type MediaBytes = ChatTarget & { name: string; bytes: ArrayBuffer; durationMs?: number }
export type MediaProgress = { requestId: string; bytes: number; total?: number }
export type VoiceStreamInput = ChatTarget & { token: string } & (
    | { action: "audio"; pcm: ArrayBuffer }
    | { action: "commit" | "close" }
  )
export type VoiceTranscript = {
  token: string
  state: "partial" | "completed" | "failed"
  text: string
}
export interface SdkMediaBridge {
  previewAvatar(input: {
    targetId: string
    type: "user" | "app" | "group"
    id: string
    name: string
  }): Promise<AuthResult<null>>
  acquire(input: MediaOpen): Promise<AuthResult<MediaLease>>
  release(input: ReadScope & { requestId: string }): Promise<AuthResult<null>>
  onProgress(fn: (event: MediaProgress) => void): () => void
  preview(input: MediaOpen): Promise<AuthResult<null>>
  copyImage(input: MediaOpen): Promise<AuthResult<null>>
  save(input: MediaOpen): Promise<AuthResult<boolean>>
  saved(input: ReadScope & { key: string }): Promise<AuthResult<boolean>>
  reveal(input: MediaOpen): Promise<AuthResult<boolean>>
  onSaved(fn: (keys: string[]) => void): () => void
  clear(input: ReadScope): Promise<AuthResult<{ removed: number; skipped: number }>>
  choose(
    input: ChatTarget & { kind: "image" | "video" | "file" },
  ): Promise<AuthResult<MediaSelection | null>>
  importBytes(input: MediaBytes): Promise<AuthResult<MediaSelection>>
  discard(input: ChatTarget & { token: string }): Promise<AuthResult<null>>
  saveOriginal(input: ChatTarget & { token: string }): Promise<AuthResult<boolean>>
  send(input: MediaInput): Promise<AuthResult<null>>
  capture(input: ChatTarget): Promise<AuthResult<null>>
  record(input: ChatTarget): Promise<AuthResult<MediaSelection | null>>
  stop(input: ChatTarget & { token: string }): Promise<AuthResult<null>>
  onCapture(fn: (event: ScreenCaptureState) => void): () => void
  onRecordShortcut(fn: (target: ChatTarget) => void): () => void
  onInterrupt(fn: () => void): () => void
  capabilities(): Promise<AuthResult<{ screenshot: boolean; recording: boolean }>>
  microphone(input: ChatTarget): Promise<AuthResult<string | null>>
  voiceStream(input: VoiceStreamInput): Promise<AuthResult<null>>
  onTranscript(fn: (event: VoiceTranscript) => void): () => void
}
export const MEDIA_SDK = {
  interrupt: "desktop-sdk:media-interrupt",
  acquire: "desktop-sdk:media-acquire",
  release: "desktop-sdk:media-release",
  progress: "desktop-sdk:media-progress",
  preview: "desktop-sdk:media-preview",
  previewAvatar: "desktop-sdk:media-preview-avatar",
  copyImage: "desktop-sdk:media-copy-image",
  save: "desktop-sdk:media-save",
  saved: "desktop-sdk:media-saved",
  reveal: "desktop-sdk:media-reveal",
  savedChanged: "desktop-sdk:media-saved-changed",
  clear: "desktop-sdk:media-clear",
  choose: "desktop-sdk:media-select",
  importBytes: "desktop-sdk:media-import",
  discard: "desktop-sdk:media-discard",
  saveOriginal: "desktop-sdk:media-save-original",
  send: "desktop-sdk:media-send",
  capture: "desktop-sdk:capture",
  record: "desktop-sdk:record",
  stop: "desktop-sdk:record-stop",
  captureState: "desktop-sdk:capture-state",
  recordShortcut: "desktop-sdk:record-shortcut",
  capabilities: "desktop-sdk:capture-capabilities",
  microphone: "desktop-sdk:microphone",
  voiceStream: "desktop-sdk:voice-stream",
  transcript: "desktop-sdk:voice-transcript",
} as const
