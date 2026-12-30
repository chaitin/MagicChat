export type VoiceAction = "voice" | "cancel" | "text"

export const VOICE_ACTION_BOTTOM = 108

// 与浮层的左右按钮共用分界线。上滑超出按钮时仍按左右区域处理，避免误发。
export function voiceActionAt(x: number, y: number, width: number, bottom: number, canTranscribe: boolean): VoiceAction {
  if (!(x >= 0 && x <= width && y >= 0 && y <= bottom)) return "cancel"
  if (bottom - y < VOICE_ACTION_BOTTOM) return "voice"
  return canTranscribe && x >= width / 2 ? "text" : "cancel"
}
