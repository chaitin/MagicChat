import type { PreparedClientMessageUpload, PreparedClientVoiceMessage } from "@/data/messages/message-upload"
import type { SDKClient } from "@/adapters/sdk/contracts"

export type AttachmentSender = Pick<SDKClient["messages"], "sendImage" | "sendFile" | "sendVideo" | "sendVoice">
export type SelectedAttachment = PreparedClientMessageUpload | PreparedClientVoiceMessage

// 只接受本机选择器或录音器返回的文件。重试由 SDK 根据 localId 从其暂存副本继续。
export async function enqueueAttachment(
  api: AttachmentSender,
  conversationId: string,
  selection: SelectedAttachment,
  replyToMessageId?: string,
  onImageQueued?: (localId: number) => Promise<void>,
) {
  const { uri, mimeType, name } = selection.upload
  if (!uri.startsWith("file:///") && !uri.startsWith("content://") && !uri.startsWith("/"))
    throw Error("invalid_source")
  const input = {
    conversationId,
    source: uri,
    contentType: mimeType,
    name,
    ...(replyToMessageId ? { replyToMessageId } : {}),
  }
  function cleanup() {
    // 回收失败不能把已受理的任务当作发送失败。
    try {
      selection.cleanup?.()
    } catch {
      /* 只清理选择器产生的临时文件。 */
    }
  }
  if ("durationMS" in selection) {
    await api.sendVoice({
      ...input,
      durationMs: selection.durationMS,
      transcript: selection.transcript?.trim() || undefined,
    })
  } else if (selection.kind === "image") {
    const queued = await api.sendImage(input)
    // 先受理再生成本机预览。缩略图不是投递的一部分，解码失败不能让用户重复发送。
    if (onImageQueued) {
      void Promise.resolve()
        .then(() => onImageQueued(queued.localId))
        .catch(() => {})
        .finally(cleanup)
      return
    }
  } else if (selection.kind === "video") await api.sendVideo(input)
  else await api.sendFile(input)

  cleanup()
}
