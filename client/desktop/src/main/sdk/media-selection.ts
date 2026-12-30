import { constants, createWriteStream } from "node:fs"
import { link, lstat, open, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { parseRange } from "../local-file-response.ts"
import type { BrowserWindow } from "electron"
import { AuthFailure } from "../../shared/auth.ts"
import { sdkWriteNeedsReview } from "../../../../shared/sdk-write.ts"
import type { SelectedMessageFile, SelectedMessageMedia } from "../../shared/account-data.ts"
import type { MediaInput, MediaBytes, MediaSelection, MediaKind } from "../../shared/sdk-media.ts"
import type { ChatTarget } from "../../shared/sdk-compose.ts"
import type { createChatWriter } from "./chat-writer.ts"
import type { SelectedMessageFileStore } from "../message-files/selected-message-file-store.ts"
import { fileIdentity, matchesFile, removeTemporaryMedia } from "../message-files/file-identity.ts"
import { detectImageContentType, selectionLifetimeMs } from "../message-files/selection-policy.ts"
import { gone } from "./media-index.ts"
import {
  chatImageSourceLimit,
  needsChatImageConversion,
} from "../../../../shared/sticker-image-processing.ts"
import { messageLengthError } from "../../shared/message-mentions.ts"

type Writer = Pick<ReturnType<typeof createChatWriter>, "selection" | "sendMedia">
type Picked = SelectedMessageFile | SelectedMessageMedia
const invalid = () => new AuthFailure("invalid_file", "文件格式不支持、内容已变化或超过大小限制")
async function openSelected(path: string, identity: string) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || fileIdentity(info) !== identity) throw invalid()
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}
// 文件选择器给的是外部路径。SDK 接收字符串路径，先从核对过身份的打开句柄复制，避免检查与读取之间换源。
async function withSnapshot<T>(
  path: string,
  identity: string,
  size: number,
  signal: AbortSignal,
  submit: (path: string) => Promise<T>,
  folder = tmpdir(),
) {
  const dir = await mkdtemp(join(folder, ".jiying-upload-"))
  try {
    const from = await openSelected(path, identity)
    const copy = join(dir, "payload")
    try {
      await pipeline(
        from.createReadStream({ autoClose: false, end: size - 1 }),
        createWriteStream(copy, { flags: "wx", mode: 0o600 }),
        { signal },
      )
      if (fileIdentity(await from.stat()) !== identity || (await lstat(copy)).size !== size)
        throw invalid()
    } finally {
      await from.close()
    }
    signal.throwIfAborted()
    return await submit(copy)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => console.warn("临时文件清理未完成"))
  }
}
export function createSelections(
  files: SelectedMessageFileStore,
  writer: (input: ChatTarget) => Writer,
) {
  const tickets = new Map<
    string,
    {
      signal: AbortSignal
      cancel: AbortController
      targetId: string
      conversationId: string
      selection: MediaSelection
      identity: string
      mime: string
      durationMs?: number
      busy: boolean
      uncertain: boolean
      requiresConversion: boolean
      dispose: () => Promise<void>
    }
  >()
  let closed = false,
    selecting = false
  const cleanup = new Set<Promise<void>>()
  function prepare(input: ChatTarget) {
    if (closed || selecting || tickets.size >= 4)
      throw new AuthFailure("busy", "请先处理已选择的文件")
    return writer(input).selection()
  }
  async function accept(
    input: ChatTarget,
    signal: AbortSignal,
    picked: Picked,
    kind: MediaKind,
    durationMs?: number,
  ): Promise<MediaSelection> {
    const { targetId } = input
    const { token, name, sizeBytes } = picked
    try {
      if (closed || signal.aborted || writer(input).selection() !== signal) throw gone()
      const file =
        kind === "video"
          ? files.getMedia(
              token,
              targetId,
              "video",
              "invalid_video_selection",
              input.conversationId,
            )
          : files.getFile(token, targetId)
      const info = await lstat(file.path)
      const mime =
        kind === "voice" ? "audio/webm" : (file.contentType ?? "application/octet-stream")
      if (!info.isFile() || info.size !== sizeBytes) throw invalid()
      if (kind === "image" && sizeBytes > chatImageSourceLimit)
        throw new AuthFailure("invalid_file", "图片原件超过 20 MiB，请改用文件发送")
      let imageSource: ArrayBuffer | undefined
      let requiresConversion = false
      if (kind === "image" || kind === "video") {
        const src = await openSelected(file.path, fileIdentity(info))
        try {
          const buffer = Buffer.alloc(kind === "image" ? sizeBytes : 16)
          const { bytesRead } = await src.read(buffer, 0, buffer.length, 0)
          if (
            kind === "image"
              ? detectImageContentType(buffer) !== mime
              : mime === "video/mp4"
                ? buffer.toString("ascii", 4, 8) !== "ftyp"
                : buffer.readUInt32BE() !== 0x1a45dfa3
          )
            throw invalid()
          if (kind === "image") {
            if (bytesRead !== sizeBytes || fileIdentity(await src.stat()) !== fileIdentity(info))
              throw invalid()
            try {
              requiresConversion = needsChatImageConversion(buffer)
            } catch (reason) {
              throw new AuthFailure(
                "invalid_file",
                reason instanceof Error ? reason.message : "图片读取失败",
              )
            }
            imageSource = buffer.buffer
          }
        } finally {
          await src.close()
        }
      }
      if (closed || signal.aborted || tickets.size >= 4 || writer(input).selection() !== signal)
        throw gone()
      const selection: MediaSelection = {
        token,
        name: kind === "voice" ? "语音.webm" : name,
        sizeBytes,
        kind,
        canSaveOriginal: file.staged === true,
        ...(file.recording ? { recording: true } : {}),
        ...(kind === "image" || kind === "video" || kind === "voice"
          ? { preview: "jiying-media://selection/" + token }
          : {}),
      }
      let timer: ReturnType<typeof setTimeout>
      const controller = new AbortController()
      const cancel = () => {
        controller.abort()
        void dispose()
      }
      async function dispose() {
        const entry = tickets.get(token)
        if (!entry || entry.busy) return
        tickets.delete(token)
        controller.abort()
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
        files.delete(token)
        if (file.staged) {
          const job = removeTemporaryMedia(file.path, entry.identity).catch(() =>
            console.warn("临时文件清理未完成"),
          )
          cleanup.add(job)
          await job
          cleanup.delete(job)
        }
      }
      tickets.set(token, {
        signal,
        cancel: controller,
        targetId,
        conversationId: input.conversationId,
        selection,
        identity: fileIdentity(info),
        mime,
        requiresConversion,
        durationMs,
        busy: false,
        uncertain: false,
        dispose,
      })
      timer = setTimeout(cancel, Math.max(0, file.selectedAt + selectionLifetimeMs - Date.now()))
      timer.unref()
      signal.addEventListener("abort", cancel, { once: true })
      return imageSource ? { ...selection, imageSource } : selection
    } catch (error) {
      await files.release(token, targetId).catch(() => {})
      throw error
    }
  }
  function lookup(input: ChatTarget & { token: string }) {
    const entry = tickets.get(input.token)
    if (
      closed ||
      !entry ||
      entry.busy ||
      entry.cancel.signal.aborted ||
      entry.targetId !== input.targetId ||
      entry.conversationId !== input.conversationId ||
      entry.signal !== writer(input).selection()
    )
      throw gone()
    return entry
  }
  return {
    accept,
    async choose(input: ChatTarget & { kind: "image" | "video" | "file" }, win: BrowserWindow) {
      if (!["file", "image", "video"].includes(input?.kind)) throw invalid()
      const signal = prepare(input)
      selecting = true
      try {
        const selected =
          input.kind === "file"
            ? await files.selectFile(input.targetId, win)
            : await files.selectMedia({ targetId: input.targetId, category: input.kind }, win)
        return selected ? await accept(input, signal, selected, input.kind) : null
      } finally {
        selecting = false
      }
    },
    async importBytes(input: MediaBytes) {
      const signal = prepare(input)
      const { bytes, durationMs } = input
      if (
        !(bytes instanceof ArrayBuffer) ||
        !bytes.byteLength ||
        bytes.byteLength > 20 * 1024 * 1024
      )
        throw invalid()
      const voice = durationMs !== undefined
      if (
        voice &&
        (!Number.isSafeInteger(durationMs) ||
          durationMs < 1 ||
          durationMs > 60000 ||
          bytes.byteLength > 1024 * 1024 ||
          bytes.byteLength < 4 ||
          new DataView(bytes).getUint32(0) !== 0x1a45dfa3)
      )
        throw invalid()
      // 不接受来自 Renderer 的 path 或 URI。粘贴、拖放及语音只经有上限的字节导入。
      if (
        !voice &&
        (typeof input.name !== "string" ||
          !input.name.trim() ||
          input.name.length > 255 ||
          /[\\/"\p{Cc}]/u.test(input.name))
      )
        throw invalid()
      selecting = true
      try {
        const picked = await files.importFile({
          targetId: input.targetId,
          bytes,
          name: voice ? "voice.bin" : input.name,
          sizeBytes: bytes.byteLength,
        })
        return await accept(
          input,
          signal,
          picked,
          voice ? "voice" : "category" in picked ? picked.category : "file",
          durationMs,
        )
      } finally {
        selecting = false
      }
    },
    async preview(token: string, request: Request) {
      const entry = tickets.get(token)
      if (!entry || entry.cancel.signal.aborted || !entry.selection.preview) throw gone()
      const file =
        entry.selection.kind === "voice"
          ? files.getFile(token, entry.targetId)
          : files.getMedia(
              token,
              entry.targetId,
              entry.selection.kind as "image" | "video",
              "invalid_image_selection",
              entry.conversationId,
            )
      const size = file.sizeBytes
      let range
      try {
        range = parseRange(request.headers.get("range") ?? undefined, size)
      } catch {
        return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } })
      }
      const headers = new Headers({
        "Content-Type": entry.mime,
        "Cache-Control": "no-store",
        "Accept-Ranges": "bytes",
        "Content-Length": String(range ? range.end - range.start + 1 : size),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      })
      if (range) headers.set("Content-Range", "bytes " + range.start + "-" + range.end + "/" + size)
      const src = await openSelected(file.path, entry.identity)
      const signal = AbortSignal.any([entry.cancel.signal, request.signal])
      if (signal.aborted) {
        await src.close()
        throw gone()
      }
      const stream = src.createReadStream({ ...range, signal })
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
        status: range ? 206 : 200,
        headers,
      })
    },
    async discard(input: ChatTarget & { token: string }) {
      await lookup(input).dispose()
      return null
    },
    async saveOriginal(
      input: ChatTarget & { token: string },
      choose: (name: string) => Promise<string | undefined>,
    ) {
      const entry = lookup(input)
      if (!entry.selection.canSaveOriginal) throw gone()
      const file =
        entry.selection.kind === "video"
          ? files.getMedia(
              input.token,
              input.targetId,
              "video",
              "invalid_video_selection",
              input.conversationId,
            )
          : files.getFile(input.token, input.targetId)
      if (!file.staged) throw gone()
      const destination = await choose(entry.selection.name)
      if (!destination) return false
      if (lookup(input) !== entry) throw gone()
      entry.busy = true
      try {
        await withSnapshot(
          file.path,
          entry.identity,
          file.sizeBytes,
          entry.cancel.signal,
          async (copy) => {
            if (
              entry.signal.aborted ||
              entry.cancel.signal.aborted ||
              closed ||
              writer(input).selection() !== entry.signal
            )
              throw gone()
            await link(copy, destination)
          },
          dirname(destination),
        )
        return true
      } catch {
        throw new AuthFailure("export_failed", "未能另存，请选择支持硬链接的目录和新文件名。")
      } finally {
        entry.busy = false
        if (closed || entry.cancel.signal.aborted) await entry.dispose()
      }
    },
    async send(input: MediaInput) {
      const entry = lookup(input)
      if (entry.uncertain)
        throw new AuthFailure("unconfirmed", "附件受理结果未确认，只能核对或另存原件")
      const { kind, name } = entry.selection
      if (entry.requiresConversion)
        throw new AuthFailure("media_not_accepted", "图片尚未完成格式转换或缩放")
      if (
        input.caption !== undefined &&
        (typeof input.caption !== "string" || input.caption.length > 100000)
      )
        throw invalid()
      const lengthError = messageLengthError(input.caption ?? "")
      if (lengthError) throw new AuthFailure("media_not_accepted", lengthError)
      const file =
        kind === "video"
          ? files.getMedia(
              input.token,
              input.targetId,
              "video",
              "invalid_video_selection",
              input.conversationId,
            )
          : files.getFile(input.token, input.targetId)
      let dispatching = false,
        accepted = false
      const check = async () => {
        if (
          !(await matchesFile(file.path, entry.identity)) ||
          entry.cancel.signal.aborted ||
          writer(input).selection() !== entry.signal
        )
          throw gone()
        // 核对引用、保存草稿或复制源文件失败时，尚未进入 SDK 的消息发送调用。
        dispatching = true
      }
      const dispatch = (source: string) =>
        writer(input).sendMedia(
          input.snapshotId,
          {
            kind,
            name,
            source,
            contentType: entry.mime,
            durationMs: entry.durationMs,
            caption: kind === "image" || kind === "video" ? input.caption?.trim() : undefined,
          },
          check,
        )
      entry.busy = true
      try {
        if (file.recording) await files.enqueueVideo(file, () => dispatch(file.path))
        else if (file.staged) await dispatch(file.path)
        else
          await withSnapshot(
            file.path,
            entry.identity,
            file.sizeBytes,
            entry.cancel.signal,
            dispatch,
          )
        accepted = true
        return null
      } catch (error) {
        if (
          dispatching &&
          !(error instanceof AuthFailure) &&
          (sdkWriteNeedsReview(error) ?? (error as { outcome?: string })?.outcome !== "not_started")
        ) {
          entry.uncertain = true
          throw new AuthFailure(
            "unconfirmed",
            "附件受理结果未确认，请先核对聊天记录和待发队列，不要重复发送",
          )
        }
        if (
          closed ||
          entry.cancel.signal.aborted ||
          !(await matchesFile(file.path, entry.identity))
        )
          throw gone()
        throw new AuthFailure(
          "media_not_accepted",
          error instanceof AuthFailure ? error.message : "附件尚未入队，请核对后重新确认或另存原件",
        )
      } finally {
        entry.busy = false
        if (accepted || closed || entry.cancel.signal.aborted) await entry.dispose()
      }
    },
    async close() {
      closed = true
      await Promise.allSettled([...tickets.values()].map((t) => t.dispose()))
      await Promise.allSettled(cleanup)
    },
  }
}
