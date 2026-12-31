import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  session,
  shell,
  type IpcMainInvokeEvent,
} from "electron"
import { AuthFailure } from "../../shared/auth"
import type { SelectedMessageMedia } from "../../shared/account-data"
import type { ScreenCaptureState } from "../../shared/desktop"
import { MEDIA_CHANNELS } from "../../shared/media"
import { MEDIA_SDK, type SdkMediaBridge, type MediaOpen } from "../../shared/sdk-media"
import type { ChatTarget } from "../../shared/sdk-compose"
import type { ReadScope } from "../../shared/sdk-chat"
import { SelectedMessageFileStore } from "../message-files/selected-message-file-store"
import { MediaPreviewWindow } from "../media-preview-window"
import { decodePreviewImage } from "../media-preview-image-decoder"
import { compileLocal, liveEnabled, loadLocal, watchLocal } from "../snapkit-dev"
import { accountFailure } from "./owner"
import { gone, type Asset } from "./media-index"
import { SavedFileManager } from "./saved-file-manager"
import { createMediaStore, type Lease } from "./media-store"
import { createSelections } from "./media-selection"
import { voiceTranscription } from "./voice-transcription"
import { toggleRecordingShortcut } from "../shortcut-manager"
import type { sdkAccounts } from "./auth"
import type { OfficeContext } from "./office-host"

type Accounts = Awaited<ReturnType<typeof sdkAccounts>>
type Input<K extends keyof SdkMediaBridge> = Parameters<SdkMediaBridge[K]>[0]
type Capture = {
  whenIdle(fn: () => void): void
  state(): ScreenCaptureState
  capture(): Promise<void>
  record(
    files: SelectedMessageFileStore,
    target?: string,
    conversation?: string,
  ): Promise<SelectedMessageMedia | null>
  stopRecording(token: string): void
  cancel(): Promise<void> | undefined
  close(): Promise<void> | undefined
}
// 截图入口单独构建，未安装原生组件和回环验收时均不启动。
async function loadCapture(
  update: (state: ScreenCaptureState) => void,
): Promise<Capture | undefined> {
  const local = liveEnabled(app.isPackaged, process.argv)
    ? join(app.getAppPath(), "../../../snapkit")
    : undefined
  if (!local && !existsSync(join(app.getAppPath(), "node_modules/@chaitin/snapkit/package.json")))
    return
  const url = pathToFileURL(join(__dirname, "capture.js")).href
  const module = await import(/* @vite-ignore */ url)
  const provider = module.createScreenshotProvider(
    local ? async () => loadLocal(await compileLocal(local)) : undefined,
    {
      nativeWarmup: process.platform === "darwin",
      onStateChange: update,
    },
  )
  if (
    ["capture", "state", "record", "stopRecording", "cancel", "close"].every(
      (k) => typeof provider?.[k] === "function",
    )
  )
    return provider
}
function outputName(asset: Asset, mime = asset.mime) {
  const { name, kind } = asset.item
  const base =
    name
      .replace(/[/\\:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 180) || "附件"
  const suffix: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
    "image/svg+xml": ".svg",
    "audio/webm": ".webm",
    "audio/mp4": ".m4a",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
  }
  const ext = suffix[mime]
  return kind !== "file" && ext && !base.toLowerCase().endsWith(ext) ? base + ext : base
}
export async function installMedia(
  controller: Accounts,
  main: () => BrowserWindow | null,
  page: string,
  isolatedTest: boolean,
  handle: <T>(channel: string, operation: (raw: unknown) => Promise<T>) => void,
  office: (targetId: string) => OfficeContext,
  developmentUrl?: string,
  systemServices = false,
  privateCallMicrophone: () => boolean = () => false,
) {
  const store = createMediaStore(controller.resources)
  const savedFiles = new SavedFileManager(app.getPath("userData"), controller.resources)
  const files = new SelectedMessageFileStore(app.getPath("userData"))
  const writer = (target: ChatTarget) => controller.reader(target?.targetId).writer(target)
  const media = (scope: ReadScope) => controller.reader(scope?.targetId).media(scope)
  const selections = createSelections(files, writer)
  const pageURL = developmentUrl ? new URL(developmentUrl).href : pathToFileURL(page).href
  const previewSession = session.fromPartition("sdk-preview-" + randomUUID(), { cache: false })
  previewSession.setPermissionRequestHandler((_wc, _permission, reply) => reply(false))
  previewSession.setPermissionCheckHandler(() => false)
  previewSession.on("will-download", (event) => event.preventDefault())
  previewSession.protocol.handle("jiying-media", (request) => store.respond(request, "preview"))
  session.defaultSession.protocol.handle("jiying-media", async (request) => {
    const url = new URL(request.url)
    if (url.hostname !== "selection") return store.respond(request, "chat")
    if (
      request.method !== "GET" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.port
    )
      return new Response(null, { status: 404 })
    try {
      return await selections.preview(url.pathname.slice(1), request)
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  let current: Lease | undefined,
    currentInput: MediaOpen | undefined,
    opening = 0,
    closed = false,
    blocked = false
  function releasePreview() {
    const previous = current
    current = undefined
    currentInput = undefined
    previous?.release()
  }
  const preview = new MediaPreviewWindow(
    join(__dirname, "../preload/mediaPreview.cjs"),
    page,
    developmentUrl,
    main,
    { session: previewSession, onClose: releasePreview },
  )
  function closePreview() {
    releasePreview()
    preview.close()
  }
  function owns(event: IpcMainInvokeEvent) {
    return (
      !closed &&
      !!current &&
      !current.signal.aborted &&
      preview.ownsSender(event.sender) &&
      event.senderFrame === event.sender.mainFrame &&
      event.senderFrame.url === pageURL + "#/media-preview"
    )
  }
  function checked(event: IpcMainInvokeEvent) {
    if (!owns(event)) throw gone()
    const source = preview.getSource(event.sender)
    if (source.kind !== "cached" || current?.token !== source.cacheKey) throw gone()
    return store.lookup(source.cacheKey, "preview")
  }
  let saving = false
  const transfers = new Map<string, AbortController>()
  const inFlight = new Set<string>()
  const exportKey = (input: Input<"release">) =>
    JSON.stringify([input.targetId, input.viewId, input.requestId])
  function saved(input: Input<"saved">) {
    const { source } = media(input).assets.find(input.key)
    if (source.type === "avatar") throw gone()
    if (source.type !== "remote") return false
    const { accountKey } = controller.workspace(input.targetId)
    try {
      return savedFiles.has(accountKey, source.fileId)
    } catch {
      // 保存记录不可用不应影响原本的图片、视频预览。
      return false
    }
  }
  async function save(win: BrowserWindow, input: MediaOpen, reveal: boolean, previewLease?: Lease) {
    const { assets } = media(input)
    const asset = assets.find(input.key)
    const session = controller.workspace(input.targetId)
    if (
      !win ||
      win.isDestroyed() ||
      closed ||
      blocked ||
      asset.source.type === "avatar" ||
      (previewLease && previewLease.asset !== asset) ||
      typeof input.requestId !== "string" ||
      !input.requestId ||
      input.requestId.length > 96
    )
      throw gone()
    const fileId = asset.source.type === "remote" ? asset.source.fileId : undefined
    const key = exportKey(input)
    const identity = JSON.stringify([session.accountKey, fileId ?? asset.item.key])
    if (transfers.has(key) || inFlight.has(identity))
      throw new AuthFailure("busy", "该文件正在处理中")
    const cancel = new AbortController()
    const signal = AbortSignal.any([
      cancel.signal,
      session.signal,
      asset.controller.signal,
      ...(previewLease ? [previewLease.signal] : []),
    ])
    transfers.set(key, cancel)
    inFlight.add(identity)
    const cancelDownload = () => store.release(input)
    if (!previewLease) signal.addEventListener("abort", cancelDownload, { once: true })
    let acquired: Lease | undefined
    try {
      const done = await savedFiles.execute(
        {
          account: session.accountKey,
          fileId,
          signal,
          async choose(reason) {
            if (saving || win.isDestroyed() || signal.aborted) throw gone()
            saving = true
            try {
              const result = await dialog.showSaveDialog(win, {
                title: reason ?? "另存为（请选择新文件名）",
                defaultPath: outputName(asset, previewLease?.mime),
              })
              if (win.isDestroyed() || signal.aborted) throw gone()
              return result.canceled ? undefined : result.filePath
            } finally {
              saving = false
            }
          },
          async acquire() {
            if (previewLease) return previewLease
            acquired = await acquire(input, "export")
            return acquired
          },
        },
        reveal
          ? (path) => {
              session.check()
              if (signal.aborted || win.isDestroyed()) throw gone()
              if (!isolatedTest) shell.showItemInFolder(path)
            }
          : undefined,
      )
      if (done && fileId && !signal.aborted) {
        const keys = assets.keysForFile(fileId)
        notify(MEDIA_SDK.savedChanged, keys)
        if (current && keys.includes(current.asset.item.key)) preview.notifySaved(current.token)
      }
      return done
    } finally {
      signal.removeEventListener("abort", cancelDownload)
      acquired?.release()
      transfers.delete(key)
      inFlight.delete(identity)
    }
  }
  ipcMain.handle(MEDIA_CHANNELS.previewInitialize, (event) => {
    checked(event)
    return preview.getPayload(event.sender)
  })
  ipcMain.handle(MEDIA_CHANNELS.previewGetTheme, async (event) => {
    checked(event)
    return (await controller.getAppSettings()).theme
  })
  function previewAction(
    channel: string,
    operation: (event: IpcMainInvokeEvent, lease: Lease) => Promise<void>,
  ) {
    ipcMain.handle(channel, async (event) => {
      try {
        const lease = checked(event)
        if (lease.asset.source.type === "avatar") throw gone()
        await operation(event, lease)
        return { ok: true, data: null }
      } catch (error) {
        const { code, message } = accountFailure(error)
        return { ok: false, error: { code, message } }
      }
    })
  }
  for (const channel of [MEDIA_CHANNELS.previewRevealCurrent, MEDIA_CHANNELS.previewSaveCurrent]) {
    previewAction(channel, async (event, lease) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || !currentInput) throw gone()
      const done = await run(
        save(win, currentInput, channel === MEDIA_CHANNELS.previewRevealCurrent, lease),
      )
      if (!done) throw new AuthFailure("cancelled", "已取消另存")
    })
  }
  async function copyImage(lease: Lease, currentLease: () => boolean) {
    if (
      isolatedTest ||
      lease.asset.item.kind !== "image" ||
      lease.handle.sizeBytes > 20 * 1024 * 1024
    )
      throw gone()
    const { stream } = await controller.resources.openStream(lease.handle, { signal: lease.signal })
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk)
    const image = await decodePreviewImage(Buffer.concat(chunks), lease.mime)
    const { width, height } = image.getSize()
    if (!width || !height || width * height > 25_000_000 || lease.signal.aborted || !currentLease())
      throw gone()
    clipboard.writeImage(image)
  }
  previewAction(MEDIA_CHANNELS.previewCopyImage, (event, lease) =>
    copyImage(lease, () => checked(event) === lease),
  )
  function notify(channel: string, data?: unknown) {
    const win = main()
    if (!closed && win && !win.isDestroyed() && win.webContents.getURL() === pageURL)
      win.webContents.send(channel, data)
  }
  function acquire(input: MediaOpen, audience: Lease["audience"]) {
    const { client, assets } = media(input)
    const asset = assets.find(input.key)
    if (asset.source.type === "avatar" && audience !== "chat") throw gone()
    if (audience === "preview" && asset.item.kind !== "video" && asset.item.kind !== "image")
      throw gone()
    return store.acquire(client, asset, input, audience, (event) =>
      notify(MEDIA_SDK.progress, event),
    )
  }
  handle(MEDIA_SDK.acquire, async (raw) => {
    const lease = await acquire(raw as MediaOpen, "chat")
    return {
      token: lease.token,
      url: lease.asset.item.kind === "file" ? "" : "jiying-media://sdk/" + lease.token,
      contentType: lease.mime,
      sizeBytes: lease.handle.sizeBytes,
    }
  })
  handle(MEDIA_SDK.release, async (raw) => {
    const input = raw as Input<"release">
    media(input)
    transfers.get(exportKey(input))?.abort()
    store.release(input)
    return null
  })
  function showPreview(epoch: number, lease: Lease, input: MediaOpen, avatarTitle?: string) {
    if (epoch !== opening || closed || blocked || lease.signal.aborted) {
      lease.release()
      throw gone()
    }
    closePreview()
    current = lease
    currentInput = avatarTitle ? undefined : input
    lease.signal.addEventListener(
      "abort",
      () => {
        if (current === lease) closePreview()
      },
      { once: true },
    )
    const name = outputName(lease.asset, lease.mime)
    try {
      preview.open(
        {
          title: avatarTitle ?? name,
          ...(avatarTitle ? { viewOnly: true } : { saved: saved(input) }),
          category: lease.asset.item.kind === "video" ? "video" : "image",
          originalName: avatarTitle ? avatarTitle + "头像" : name,
          contentType: lease.mime,
          resourceUrl: "jiying-media://sdk/" + lease.token,
        },
        { kind: "cached", targetId: input.targetId, cacheKey: lease.token },
      )
    } catch (error) {
      closePreview()
      throw error
    }
    return null
  }
  handle(MEDIA_SDK.preview, async (raw) => {
    const input = raw as MediaOpen
    return showPreview(++opening, await acquire(input, "preview"), input)
  })
  handle(MEDIA_SDK.previewAvatar, async (raw) => {
    const request = raw as Input<"previewAvatar">
    if (blocked || closed || typeof request?.name !== "string" || request.name.length > 256)
      throw gone()
    const title = request.name.trim() || "头像"
    const { directory, session } = office(request.targetId)
    const asset = directory.previewAvatar(request.id, request.type)
    const input = {
      targetId: request.targetId,
      viewId: randomUUID(),
      requestId: randomUUID(),
      key: asset.item.key,
    }
    const epoch = ++opening
    try {
      const lease = await store.acquire(session.client, asset, input, "preview")
      lease.signal.addEventListener("abort", () => asset.controller.abort(), { once: true })
      session.check()
      return showPreview(epoch, lease, input, title)
    } catch (error) {
      asset.controller.abort()
      throw error
    }
  })
  handle(MEDIA_SDK.saved, async (raw) => saved(raw as Input<"saved">))
  handle(MEDIA_SDK.save, async (raw) => run(save(main()!, raw as MediaOpen, false)))
  handle(MEDIA_SDK.reveal, async (raw) => run(save(main()!, raw as MediaOpen, true)))
  handle(MEDIA_SDK.copyImage, async (raw) => {
    const input = raw as MediaOpen
    const asset = media(input).assets.find(input.key)
    if (isolatedTest || asset.source.type === "avatar" || asset.item.kind !== "image") throw gone()
    const lease = await acquire(input, "export")
    try {
      await copyImage(lease, () => media(input).assets.find(input.key) === asset)
      return null
    } finally {
      lease.release()
    }
  })
  handle(MEDIA_SDK.clear, async (raw) => media(raw as ReadScope).client.storage.clearCache())
  const capture = isolatedTest
    ? undefined
    : await loadCapture((state) => notify(MEDIA_SDK.captureState, state)).catch(() => undefined)
  const stopLocal =
    capture &&
    systemServices &&
    liveEnabled(app.isPackaged, process.argv) &&
    process.env.SNAPKIT_TRACE !== "1"
      ? watchLocal(join(app.getAppPath(), "../../../snapkit"), () =>
          capture.whenIdle(() => {
            if (!closed) {
              app.relaunch({ args: [app.getAppPath(), "--snapkit-dev"] })
              app.quit()
            }
          }),
        )
      : undefined
  let mic: { signal: AbortSignal; deadline: number } | undefined
  let voice: ReturnType<typeof voiceTranscription> | undefined
  function mayUseMic(wc: Electron.WebContents | null, isFrame: boolean) {
    const win = main()
    return (
      !closed &&
      !blocked &&
      !!win &&
      !win.isDestroyed() &&
      wc === win.webContents &&
      isFrame &&
      wc.getURL() === pageURL &&
      (privateCallMicrophone() ||
        (!isolatedTest &&
          !!mic &&
          !mic.signal.aborted &&
          Date.now() < mic.deadline &&
          win.isFocused()))
    )
  }
  session.defaultSession.setPermissionCheckHandler(
    (wc, type, _origin, details) =>
      (type === "media" && details.mediaType === "audio" && mayUseMic(wc, details.isMainFrame)) ||
      (systemServices &&
        type === "notifications" &&
        details.isMainFrame &&
        wc === main()?.webContents &&
        wc?.getURL() === pageURL),
  )
  session.defaultSession.setPermissionRequestHandler((wc, type, reply, details) => {
    if (type === "notifications") {
      reply(
        systemServices &&
          details.isMainFrame &&
          wc === main()?.webContents &&
          wc.getURL() === pageURL,
      )
      return
    }
    const allowed =
      type === "media" &&
      "mediaTypes" in details &&
      details.mediaTypes?.length === 1 &&
      details.mediaTypes[0] === "audio" &&
      mayUseMic(wc, details.isMainFrame)
    if (allowed) mic = undefined
    reply(allowed)
  })
  handle(MEDIA_SDK.microphone, async (raw) => {
    const target = raw as ChatTarget
    const signal = writer(target).selection()
    if (isolatedTest || blocked || closed || !main()?.isFocused()) return null
    voice?.close()
    voice = voiceTranscription(media(target).client.speech, signal, (event) =>
      notify(MEDIA_SDK.transcript, event),
    )
    mic = { signal, deadline: Date.now() + 5000 }
    return voice.token
  })
  handle(MEDIA_SDK.voiceStream, async (raw) => {
    const input = raw as Input<"voiceStream">
    if (blocked || closed || !voice || voice.signal !== writer(input).selection()) throw gone()
    await voice.handle(input)
    return null
  })
  handle(MEDIA_SDK.capabilities, async () => ({
    screenshot: !!capture,
    recording: !!capture?.state().recordingAvailable,
  }))
  let capturing: AbortSignal | undefined
  // 原生预览决定是否交付录屏，交付只签发选择令牌，绝不在这里提交消息。
  async function startCapture(input: ChatTarget, record: boolean) {
    const signal = writer(input).selection()
    if (
      !capture ||
      closed ||
      blocked ||
      capturing ||
      !main()?.isFocused() ||
      powerMonitor.getSystemIdleState(1) === "locked"
    )
      throw new AuthFailure("capture_unavailable", "当前无法截图或录屏")
    capturing = signal
    const cancel = () => {
      void capture.cancel()
    }
    signal.addEventListener("abort", cancel, { once: true })
    try {
      if (!record) {
        await capture.capture()
        return null
      }
      const selected = await capture.record(files, input.targetId, input.conversationId)
      if (!selected) return null
      if (blocked || closed) {
        await files.release(selected.token, input.targetId).catch(() => {})
        return null
      }
      return await selections.accept(input, signal, selected, "video")
    } finally {
      signal.removeEventListener("abort", cancel)
      capturing = undefined
    }
  }
  handle(MEDIA_SDK.stop, async (raw) => {
    const input = raw as Input<"stop">
    if (
      !capture ||
      capturing !== writer(input).selection() ||
      typeof input.token !== "string" ||
      capture.state().stopToken !== input.token
    )
      throw gone()
    capture.stopRecording(input.token)
    return null
  })
  const pending = new Set<Promise<unknown>>()
  function run<T>(job: Promise<T>) {
    pending.add(job)
    return job.finally(() => pending.delete(job))
  }
  handle(MEDIA_SDK.capture, async (raw) => run(startCapture(raw as ChatTarget, false)))
  handle(MEDIA_SDK.record, async (raw) => run(startCapture(raw as ChatTarget, true)))
  handle(MEDIA_SDK.choose, async (raw) => selections.choose(raw as Input<"choose">, main()!))
  handle(MEDIA_SDK.importBytes, async (raw) =>
    run(selections.importBytes(raw as Input<"importBytes">)),
  )
  handle(MEDIA_SDK.discard, async (raw) => run(selections.discard(raw as Input<"discard">)))
  handle(MEDIA_SDK.saveOriginal, async (raw) => {
    const win = main()!
    if (saving || closed || blocked) throw gone()
    saving = true
    try {
      return await run(
        selections.saveOriginal(raw as Input<"saveOriginal">, async (name) => {
          const choice = await dialog.showSaveDialog(win, {
            title: "另存原件（请选择新文件名）",
            defaultPath: name.replace(/[/\\:*?"<>|\p{Cc}\p{Cf}]/gu, "_"),
          })
          if (closed || blocked || win.isDestroyed()) throw gone()
          return choice.canceled ? undefined : choice.filePath
        }),
      )
    } finally {
      saving = false
    }
  })
  handle(MEDIA_SDK.send, async (raw) => run(selections.send(raw as Input<"send">)))
  return {
    owns,
    async shortcut() {
      if (
        !capture ||
        !systemServices ||
        closed ||
        blocked ||
        capturing ||
        powerMonitor.getSystemIdleState(1) === "locked"
      )
        return
      await run(capture.capture())
    },
    async recordShortcut() {
      if (!systemServices || closed || blocked || powerMonitor.getSystemIdleState(1) === "locked")
        return
      if (!capture?.state().recordingAvailable)
        throw new AuthFailure("recording_unavailable", "录屏组件尚未就绪或当前系统不支持录屏")
      await toggleRecordingShortcut(capture, async () => {
        if (capturing) return
        const target = controller.recordingTarget()
        if (target) {
          // 当前可发送对话沿用工具栏的录制、预览和确认，不把文件路径发给页面。
          notify(MEDIA_SDK.recordShortcut, target)
        } else {
          await run(capture.record(files))
        }
      })
    },
    availability(unavailable: boolean) {
      blocked = unavailable
      if (blocked) {
        for (const cancel of transfers.values()) cancel.abort()
        opening++
        mic = undefined
        voice?.close()
        closePreview()
        void capture?.cancel()
        notify(MEDIA_SDK.interrupt)
      }
    },
    theme: preview.notifyThemeChanged.bind(preview),
    async close() {
      closed = true
      for (const cancel of transfers.values()) cancel.abort()
      stopLocal?.()
      mic = undefined
      voice?.close()
      closePreview()
      await Promise.allSettled([capture?.close(), store.close(), ...pending])
      savedFiles.close()
      await selections.close()
      await files.discardRecordings()
    },
  }
}
