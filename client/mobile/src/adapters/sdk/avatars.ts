import type { EntityReference } from "@/domain/entities/entity-profile"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { AvatarMetadata } from "@/components/avatar/avatar-source"
import { trackResource } from "@/diagnostics/mobile-memory"
import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "./target"
import { isRevoked, messageSender } from "../../../../shared/sdk-display"

export function sdkAvatarDetails(
  manager: Pick<SDKManager, "current">,
  { client }: SDKSession,
): AvatarMetadata {
  const active = () => manager.current()?.client === client
  return {
    async topicSender(id, parentId, sourceId, seq, signal) {
      if (!sourceId || !parentId || !active() || signal.aborted) return
      const message = await client.messages.get(sourceId)
      if (!active() || signal.aborted) return
      let sender: { id: string; type: "user" | "app" } | undefined
      if (message) {
        if (
          message.id !== sourceId ||
          message.conversation_id !== parentId ||
          (message.conversationId !== undefined && message.conversationId !== parentId) ||
          message.seq !== seq ||
          isRevoked(message)
        )
          return
        const author = messageSender(message)
        if (!author || author.type === "system") return
        sender = { id: author.id, type: author.type }
      } else {
        const detail = await client.topics.get(id, { signal })
        const topic = detail.conversation.topic
        if (
          !active() ||
          signal.aborted ||
          detail.conversation.id !== id ||
          topic.parent_conversation_id !== parentId ||
          topic.source_message_id !== sourceId ||
          topic.archived
        )
          return
        sender = topic.source_sender
      }
      if (!sender || !sender.id || (sender.type !== "user" && sender.type !== "app")) return
      const [user] =
        sender.type === "user"
          ? await client.contacts.getUsers([sender.id], { signal })
          : await client.contacts.getApps([sender.id])
      if (!active() || signal.aborted || !user || user.id !== sender.id) return
      return {
        id: sender.id,
        type: sender.type,
        name: ("nickname" in user && user.nickname?.trim()) || user.name,
        avatar: user.avatar ?? "",
      }
    },
  }
}

// 图片来源由 SDK 根据实体资料解析；URL 只在界面用作版本标记，不能作为下载地址。
export function sdkAvatarLoader(
  manager: Pick<SDKManager, "current">,
  session: SDKSession,
  record?: (name: "sdk.avatar_read" | "sdk.avatar_join" | "sdk.avatar_reuse") => void,
) {
  const scope = sdkAvatarServer(session.account)
  type Image = Awaited<ReturnType<typeof session.client.avatars.acquire>>
  type Request = {
    request: Promise<Image>
    cancel: AbortController
    key: string
    version?: string
    refresh: boolean
    readers: number
    settled: boolean
  }
  const loading = new Map<string, Request>()
  const recent = new Map<string, { task: Request; resource: ResolvedResource; releaseCount?: () => void }>()

  function matches(server: ServerTarget) {
    const current = manager.current()
    return current?.client === session.client && current.account.key === session.account.key &&
      server.id === scope.id && server.url === scope.url
  }

  const keyOf = (entity: EntityReference) => JSON.stringify([entity.type, entity.id])
  function peek(server: ServerTarget, entity: EntityReference) {
    return matches(server) ? recent.get(keyOf(entity))?.resource ?? null : null
  }

  // 缓存和每个正在展示的读者各持一份引用。淘汰不会提前归还屏幕上的文件。
  function release(task: Request) {
    if (--task.readers !== 0) return
    if (loading.get(task.key) === task) loading.delete(task.key)
    if (!task.settled) task.cancel.abort()
    void task.request.then(image => image?.release()).catch(() => {})
  }

  function forget(key: string) {
    const entry = recent.get(key)
    if (!entry) return
    recent.delete(key)
    entry.releaseCount?.()
    release(entry.task)
  }

  function invalidate() {
    for (const task of loading.values()) if (task.version !== undefined) task.cancel.abort()
    loading.clear()
    for (const key of recent.keys()) forget(key)
  }

  // acquire 本身也可能触发资料同步。普通资料更新不能打断此次读取，换图或移除时才取消。
  function profileChanged(entity: EntityReference, obsolete = false) {
    const key = keyOf(entity)
    forget(key)
    if (obsolete) {
      loading.get(key)?.cancel.abort()
      loading.delete(key)
    }
  }

  function remember(task: Request, resource: ResolvedResource) {
    forget(task.key)
    if (recent.size >= 32) forget(recent.keys().next().value!)
    task.readers++
    recent.set(task.key, { task, resource, releaseCount: trackResource("avatarFiles") })
  }

  const resolve = async (
    server: ServerTarget,
    entity: EntityReference,
    signal: AbortSignal,
    refresh = false,
    version?: string,
  ): Promise<ResolvedResource | null> => {
    if (signal.aborted || !entity.id || !matches(server)) return null
    // undefined 是普通头像或原图；空串是消息已到、资料未到，只查 SDK 本地文件。
    const chat = version !== undefined
    const key = chat ? keyOf(entity) : JSON.stringify([entity.type, entity.id, refresh])
    if (refresh) forget(keyOf(entity))
    const cached = recent.get(key)
    if (cached && cached.task.version === version) {
      record?.("sdk.avatar_reuse")
      recent.delete(key)
      recent.set(key, cached)
      cached.task.readers++
      signal.addEventListener("abort", () => release(cached.task), { once: true })
      return cached.resource
    }
    let task = loading.get(key)
    if (task && (task.version !== version || task.refresh !== refresh)) {
      task.cancel.abort()
      loading.delete(key)
      task = undefined
    }
    if (!task) {
      record?.("sdk.avatar_read")
      const cancel = new AbortController()
      const request = session.client.avatars.acquire(entity.type, entity.id, {
        signal: cancel.signal, cacheOnly: version === "", refresh: refresh && version !== "",
      })
      task = { key, version, refresh, request, cancel, readers: 0, settled: false }
      loading.set(key, task)
    } else record?.("sdk.avatar_join")
    const shared = task
    shared.readers++
    const leave = () => release(shared)
    signal.addEventListener("abort", leave, { once: true })
    let displaying = false
    try {
      const image = await shared.request
      if (signal.aborted || shared.cancel.signal.aborted || !matches(server)) return null
      if (!image) {
        if (chat) forget(key)
        return null
      }
      if (
        image.kind !== entity.type || image.id !== entity.id || !image.localUri.startsWith("file:///") ||
        !["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"].includes(image.contentType)
      ) return null
      const resource: ResolvedResource = {
        identity: JSON.stringify([scope.id, entity.type, entity.id]),
        uri: image.localUri,
        sizeBytes: image.sizeBytes,
        mimeType: image.contentType,
        source: "cache",
      }
      if (chat && !refresh && !image.stale && loading.get(key) === shared) remember(shared, resource)
      displaying = true
      return resource
    } finally {
      shared.settled = true
      if (!signal.aborted && loading.get(key) === shared) loading.delete(key)
      if (!displaying && !signal.aborted) {
        signal.removeEventListener("abort", leave)
        leave()
      }
    }
  }
  return Object.assign(resolve, { invalidate, peek, profileChanged })
}
