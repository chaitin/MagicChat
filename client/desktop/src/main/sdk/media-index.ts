import { uiPublicText, uiAttachmentIds, type UIMessage } from "../../../../sdk/typescript/ui-message.ts"
import { randomUUID } from "node:crypto"
import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import { AuthFailure } from "../../shared/auth.ts"
import { fromUser, isRevoked, messageSender } from "../../../../shared/sdk-display.ts"
import { formatMentionText } from "../../shared/message-mentions.ts"
import { richBody } from "./chat-bodies.ts"
import type { MediaItem } from "../../shared/sdk-media.ts"
import type { MentionChoice, MentionMember } from "../../shared/sdk-compose.ts"
import type { ForwardItem, ReadPage, ReadRoom } from "../../shared/sdk-chat.ts"

type Client = ActiveAccount["client"]
export type MediaSource = Pick<Client, "attachments" | "avatars" | "storage">
type Message = Awaited<ReturnType<Client["messages"]["list"]>>["messages"][number]
type Room = Awaited<ReturnType<Client["conversations"]["list"]>>[number]
type Resource = {
  item: MediaItem
  mime: string
  source:
    | { type: "avatar"; kind: "user" | "app" | "group"; id: string }
    | { type: "pending"; localId: number }
    | { type: "remote"; fileId: string }
}
export type Asset = Resource & { controller: AbortController; identity: string }
export const gone = () => new AuthFailure("media_unavailable", "资源已失效，请重新打开消息")

type MessageBody = NonNullable<Message["parsedBody"]>
type Bundle = Extract<MessageBody, { type: "forward_bundle" }>
type RemoteBody = Extract<Bundle["items"][number]["body"], { fileId: string }>
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
// SDK 已限制层数和总条数。只从规范化子正文投影显示字段，不透传原始 URL、摘要或附件 ID。
function forwardItems(
  bundle: Bundle,
  path: string,
  attach: (key: string, body: RemoteBody) => MediaItem,
  mention?: (id: string) => string | undefined,
  uiAssets?: (key: string, body: UIMessage) => Record<string, MediaItem>,
): ForwardItem[] {
  const format = (s: string) => formatMentionText(s, (target) => mention?.(target.id))
  return bundle.items.map(({ senderName, sentAt, body }, index): ForwardItem => {
    const key = path + ":" + index
    const base = { author: senderName, time: sentAt, kind: "summary" as const }
    switch (body.type) {
      case "unsupported":
        return { ...base, text: body.summary }
      case "ui":
        return { ...base, text: uiPublicText(body), rich: body, uiAssets: uiAssets?.(key, body) }
      case "forward_bundle":
        return {
          ...base,
          text: "[合并转发] " + body.itemCount + " 条消息",
          bundle: forwardItems(body, key, attach, mention, uiAssets),
        }
      case "markdown":
      case "text":
        return { ...base, kind: body.type, text: format(body.content) }
      case "chart":
        return { ...base, text: body.title, rich: richBody(body) }
      case "card":
        return {
          ...base,
          rich: richBody(body),
          text: "[名片] " + body.title + (body.description ? "\n" + body.description : ""),
        }
      case "link":
        return { ...base, text: "[链接] " + body.title, rich: richBody(body) }
      case "sticker":
        return {
          ...base,
          text: "[表情]",
          stickerId:
            uuid.test(body.stickerId) || /^builtin:[0-9]{4}$/.test(body.stickerId)
              ? body.stickerId
              : undefined,
        }
      case "video":
      case "image":
      case "voice":
      case "file": {
        const caption =
          body.type === "file" ? body.name : body.type === "voice" ? body.transcript : body.caption
        const label = { image: "图片", video: "视频", file: "文件", voice: "语音" }[body.type]
        return {
          ...base,
          kind: "captionType" in body && body.captionType === "markdown" ? "markdown" : "summary",
          text: "[" + label + "]" + (caption ? " " + format(caption) : ""),
          media: uuid.test(body.fileId) ? attach(key, body) : undefined,
        }
      }
    }
  })
}

// 渲染端只能引用本次已交付快照中的随机键，不能自行指定 SDK 实体、文件或本地任务。
export function mediaIndex(active: () => boolean) {
  const assets = new Map<string, Asset>()
  const messages = new Map<string, Asset>(),
    members = new Map<string, Asset>(),
    avatars = new Map<string, Asset>()
  function drop(map: Map<string, Asset>, key: string) {
    const old = map.get(key)
    if (old) {
      map.delete(key)
      assets.delete(old.item.key)
      old.controller.abort()
    }
  }
  function put(map: Map<string, Asset>, key: string, identity: string, resource: Resource) {
    const old = map.get(key)
    if (old?.identity === identity) return old.item
    drop(map, key)
    const asset = { ...resource, identity, controller: new AbortController() }
    map.set(key, asset)
    assets.set(asset.item.key, asset)
    return asset.item
  }
  function clearPage() {
    for (const key of messages.keys()) drop(messages, key)
    for (const key of members.keys()) drop(members, key)
  }
  return {
    // 提及候选来自当前群的完整名单，独立于通讯录和消息翻页。只在菜单可见时取图。
    memberAvatars(choices: MentionChoice[]): MentionMember[] {
      const keep = new Set<string>()
      const rows = choices.map((choice) => {
        const { targetType: kind, id } = choice
        if ((kind !== "user" && kind !== "app") || !uuid.test(id)) return choice
        const key = kind + ":" + id
        keep.add(key)
        const avatar = put(members, key, key, {
          item: { key: randomUUID(), kind: "image", name: "头像" },
          mime: "",
          source: { type: "avatar", kind, id },
        })
        return { ...choice, avatarKey: avatar.key }
      })
      for (const key of members.keys()) if (!keep.has(key)) drop(members, key)
      return rows
    },
    rooms(cards: Map<string, ReadRoom>, rows: Room[]) {
      const keep = new Set<string>()
      for (const row of rows) {
        const card = cards.get(row.id),
          entity = row.entityProfile
        if (!card || !entity || !(entity.avatar || row.avatar)) continue
        const { type: kind, id } = entity
        const item = put(avatars, row.id, JSON.stringify([kind, id, entity.avatar, row.avatar]), {
          item: { key: randomUUID(), kind: "image", name: "头像" },
          mime: "",
          source: { type: "avatar", kind, id },
        })
        card.avatarKey = item.key
        keep.add(row.id)
      }
      for (const id of avatars.keys()) if (!keep.has(id)) drop(avatars, id)
    },
    prune(cards: Map<string, ReadRoom>) {
      for (const key of avatars.keys()) if (!cards.has(key)) drop(avatars, key)
    },
    page(
      page: ReadPage,
      rows: Message[],
      userId: string,
      cid: string,
      mention?: (id: string) => string | undefined,
      source?: Extract<Message, { sendStatus: "sent" }>,
    ) {
      const keep = new Set<string>()
      function attach(
        key: string,
        body: Extract<MessageBody, { type: MediaItem["kind"] }>,
        ref: NonNullable<Message["attachmentRef"]>,
        clientId?: string,
      ) {
        const kind = body.type
        const name =
          ("name" in body && body.name) ||
          { image: "图片", voice: "语音", file: "文件", video: "视频" }[kind]
        const mime = ("contentType" in body && body.contentType) || ""
        const fields = {
          kind,
          name,
          sizeBytes: "sizeBytes" in body ? body.sizeBytes : undefined,
          durationMs: "durationMs" in body ? body.durationMs : undefined,
          width: "width" in body ? body.width : undefined,
          height: "height" in body ? body.height : undefined,
          caption: "caption" in body ? body.caption : undefined,
          captionType: "captionType" in body ? body.captionType : undefined,
          transcript: "transcript" in body ? body.transcript : undefined,
        }
        keep.add(key)
        return put(messages, key, JSON.stringify([ref, fields, mime, clientId]), {
          item: { key: randomUUID(), ...fields },
          mime,
          source: ref,
        })
      }
      function uiAssets(key: string, body: UIMessage) {
        return Object.fromEntries(
          uiAttachmentIds(body).map((fileId) => [
            fileId,
            attach(key + ":ui:" + fileId, { type: "image", fileId }, { type: "remote", fileId }),
          ]),
        )
      }
      for (const row of source ? [...rows, source] : rows) {
        const root = row === source ? page.source : undefined
        if (row === source) {
          if (
            !root ||
            root.kind === "revoked" ||
            page.before ||
            page.gap ||
            row.id !== root.id ||
            row.seq !== root.seq ||
            isRevoked(row) ||
            row.conversationId === cid ||
            row.conversation_id !== row.conversationId
          )
            continue
        } else if (row.conversationId !== cid || row.conversation_id !== cid) continue
        const prefix = root ? "source:" : ""
        const revoked = isRevoked(row)
        // 聊天中的发送人不一定是通讯录成员。按本页已确认的发送人签发独立头像键，
        // 同一发送人共用授权；最后一条消息离页时与该页附件一起收回。
        if (row.sendStatus === "sent") {
          const sender = messageSender(row)
          if (
            sender &&
            sender.type !== "system" &&
            uuid.test(sender.id) &&
            !(sender.type === "user" && sender.id === userId)
          ) {
            const target =
              root ??
              page.messages.find(
                (m) =>
                  m.id === row.id &&
                  m.seq === row.seq &&
                  (m.kind === "revoked") === revoked &&
                  m.senderId === sender.id &&
                  m.senderType === sender.type,
              )
            if (target) {
              const key = prefix + "sender:" + sender.type + ":" + sender.id
              keep.add(key)
              target.senderAvatarKey = put(messages, key, key, {
                item: { key: randomUUID(), kind: "image", name: "头像" },
                mime: "",
                source: { type: "avatar", kind: sender.type, id: sender.id },
              }).key
            }
          }
        }
        // 撤回后仍可显示当前页发送人的头像，但不能再为正文或转发附件签发授权。
        if (revoked) continue
        const body = row.parsedBody
        if (row.sendStatus === "sent" && body?.type === "forward_bundle") {
          const parent =
            root ??
            page.messages.find((m) => m.id === row.id && m.seq === row.seq && m.kind !== "revoked")
          if (parent)
            parent.bundle = forwardItems(
              body,
              prefix + "bundle:" + row.id,
              (key, child) => attach(key, child, { type: "remote", fileId: child.fileId }),
              mention,
              uiAssets,
            )
          continue
        }
        if (row.sendStatus === "sent" && body?.type === "ui") {
          const target = root ?? page.messages.find((m) => m.id === row.id && m.kind !== "revoked")
          if (target) target.uiAssets = uiAssets(prefix + row.id, body)
          continue
        }
        if (
          !row.attachmentRef ||
          !body ||
          !(
            body.type === "file" ||
            body.type === "image" ||
            body.type === "video" ||
            body.type === "voice"
          )
        )
          continue
        const ref = row.attachmentRef
        const confirmed = row.sendStatus === "sent"
        if (
          confirmed
            ? ref.type !== "remote" || !("fileId" in body) || ref.fileId !== body.fileId
            : ref.type !== "pending" || ref.localId !== row.localId || !fromUser(row, userId)
        )
          continue
        const destination = confirmed
          ? (root ?? page.messages.find((m) => m.id === row.id && m.kind !== "revoked"))
          : page.outbox?.find(
              (m) => m.localId === row.localId && m.clientMessageId === row.clientMessageId,
            )
        if (!destination) continue
        const key = confirmed ? prefix + row.id : "pending:" + row.localId
        destination.media = attach(key, body, ref, row.clientMessageId)
      }
      for (const key of messages.keys()) if (!keep.has(key)) drop(messages, key)
    },
    keysForFile(fileId: string) {
      if (!active()) throw gone()
      return [...messages.values()].flatMap(({ source, item }) =>
        source.type === "remote" && source.fileId === fileId ? [item.key] : [],
      )
    },
    find(key: string) {
      const asset = assets.get(key)
      if (!active() || !asset) throw gone()
      return asset
    },
    clearPage,
    clearSource() {
      for (const key of messages.keys()) if (key.startsWith("source:")) drop(messages, key)
    },
    close() {
      clearPage()
      for (const key of avatars.keys()) drop(avatars, key)
    },
  }
}
