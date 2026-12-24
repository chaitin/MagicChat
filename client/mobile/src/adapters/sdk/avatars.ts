import type { EntityReference } from "@/domain/entities/entity-profile"
import type { ResolvedResource } from "@/core/resource-models"
import type { ServerTarget } from "@/core/server-target"
import type { AvatarMetadata } from "@/components/avatar/avatar-source"
import { trackResource } from "@/diagnostics/mobile-memory"
import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "./target"

export function sdkAvatarDetails(
  manager: Pick<SDKManager, "current">,
  { client }: SDKSession,
): AvatarMetadata {
  const active = () => manager.current()?.client === client
  return {
    watchMembers(groupId, receive) {
      if (!active()) return () => {}
      return client.contacts.watch(
        { kind: "members", groupId },
        (rows) => {
          if (!active()) return
          receive(
            rows.flatMap((row) =>
              row.role && !row.pending
                ? [
                    {
                      id: row.id,
                      type: row.type,
                      role: row.role,
                      name: row.name,
                      nickname: row.type === "user" ? (row.nickname ?? "") : "",
                      avatar: row.avatar ?? "",
                    },
                  ]
                : [],
            ),
          )
        },
        () => receive([]),
      )
    },
    async topicSender(id, parentId, sourceId, seq, signal) {
      if (!sourceId || !parentId || !active() || signal.aborted) return
      const message = await client.messages.get(sourceId)
      if (!active() || signal.aborted) return
      let sender: { id: string; type: "user" | "app" } | undefined
      if (message) {
        if (
          message.id !== sourceId ||
          message.conversation_id !== parentId ||
          message.seq !== seq ||
          message.revoked_at ||
          message.revoked
        )
          return
        sender = message.sender as typeof sender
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
  type Image = Awaited<ReturnType<typeof session.client.avatars.get>>
  type Request = {
    request: Promise<Image>
    cancel: AbortController
    readers: number
    settled: boolean
    releaseCount?: () => void
  }
  const loading = new Map<string, Request>()
  const visible = new Map<string, Request>()

  // 只共享当前仍有聊天行使用的文件描述，不持有位图。失效时不打断其他行已发出的读取。
  function invalidate() {
    loading.clear()
    for (const entry of visible.values()) entry.releaseCount?.()
    visible.clear()
  }

  async function load(entity: EntityReference, signal: AbortSignal, refresh: boolean, version?: string) {
    const key = JSON.stringify([entity.type, entity.id, refresh, version])
    if (refresh) invalidate()
    let task = visible.get(key) ?? loading.get(key)
    if (!task) {
      record?.("sdk.avatar_read")
      const cancel = new AbortController()
      const request = session.client.avatars.get(entity.type, entity.id, { signal: cancel.signal, refresh })
      task = { request, cancel, readers: 0, settled: false }
      loading.set(key, task)
    } else record?.(task.settled ? "sdk.avatar_reuse" : "sdk.avatar_join")
    const shared = task
    shared.readers++
    const leave = () => {
      if (--shared.readers !== 0) return
      if (loading.get(key) === shared) loading.delete(key)
      if (visible.get(key) === shared) {
        visible.delete(key)
        shared.releaseCount?.()
      }
      if (!shared.settled) shared.cancel.abort()
    }
    signal.addEventListener("abort", leave, { once: true })
    try {
      const image = await shared.request
      if (
        version &&
        !refresh &&
        loading.get(key) === shared &&
        shared.readers &&
        visible.size < 32 &&
        image &&
        !image.stale &&
        image.kind === entity.type &&
        image.id === entity.id &&
        image.localUri.startsWith("file:///") &&
        manager.current()?.client === session.client
      ) {
        shared.releaseCount = trackResource("avatarFiles")
        visible.set(key, shared)
      }
      return image
    } finally {
      shared.settled = true
      if (loading.get(key) === shared) loading.delete(key)
      if (visible.get(key) !== shared && !signal.aborted) {
        signal.removeEventListener("abort", leave)
        leave()
      }
    }
  }
  const resolve = async (
    server: ServerTarget,
    entity: EntityReference,
    signal: AbortSignal,
    refresh = false,
    version?: string,
  ): Promise<ResolvedResource | null> => {
    const active = () => !signal.aborted && manager.current()?.client === session.client
    if (!active() || !entity.id || server.id !== scope.id || server.url !== scope.url) return null
    const image = await load(entity, signal, refresh, version)
    if (
      !active() ||
      !image ||
      image.kind !== entity.type ||
      image.id !== entity.id ||
      !image.localUri.startsWith("file:///") ||
      !["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"].includes(image.contentType)
    )
      return null
    return {
      identity: JSON.stringify([scope.id, entity.type, entity.id]),
      uri: image.localUri,
      sizeBytes: image.sizeBytes,
      mimeType: image.contentType,
      source: "cache",
    }
  }
  return Object.assign(resolve, { invalidate })
}
