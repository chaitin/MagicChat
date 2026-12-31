import { readUIMessage, type UIMessage } from '../ui-message.ts'
import { normalizeMeetingCard, type MeetingReference } from '../meeting-reference.ts'
import { normalizeDocumentCardMetadata, type DocumentCardMetadata } from '../document-card.ts'
import { normalizeChartMessageBody, type ClientChartMessageBody } from './chart.ts'

export type ClientTextMessageBody = {
  content: string
  type: 'text'
}

export type ClientMarkdownMessageBody = {
  content: string
  type: 'markdown'
}

export type ClientChoiceMessageBody = {
  content: string
  contentType: 'text' | 'markdown'
  options: Array<{
    id: string
    label: string
  }>
  selection: 'single' | 'multiple'
  type: 'choice'
}

export type ClientLinkMessageBody = {
  title: string
  type: 'link'
  url: string
}

export type ClientCardMessageBody = DocumentCardMetadata & {
  rtc?: MeetingReference
  description: string
  title: string
  type: 'card'
  url: string
}

export type ClientFileMessageBody = {
  fileId: string
  name: string
  sizeBytes: number
  type: 'file'
}

export type ImageCaptionType = 'text' | 'markdown'

export type ClientStickerMessageBody = { type: 'sticker'; stickerId: string }

export type ClientImageMessageBody = {
  caption?: string
  captionType?: ImageCaptionType
  fileId: string
  height?: number
  type: 'image'
  width?: number
}

export type ClientVideoMessageBody = {
  caption?: string
  captionType?: ImageCaptionType
  contentType: 'video/mp4' | 'video/webm'
  fileId: string
  name: string
  sizeBytes: number
  type: 'video'
}

export type ClientVoiceMessageBody = {
  contentType: string
  durationMs: number
  /** @deprecated 旧展示字段，新代码统一使用 durationMs。 */
  durationMS: number
  fileId: string
  sizeBytes: number
  transcript: string
  type: 'voice'
}

export type ClientForwardableMessageBody =
  | { type: 'unsupported'; summary: string }
  | UIMessage
  | ClientStickerMessageBody
  | ClientTextMessageBody
  | ClientMarkdownMessageBody
  | ClientLinkMessageBody
  | ClientCardMessageBody
  | ClientChartMessageBody
  | ClientFileMessageBody
  | ClientImageMessageBody
  | ClientVideoMessageBody
  | ClientVoiceMessageBody
  | ClientForwardBundleMessageBody

export type ClientForwardBundleItem = {
  body: ClientForwardableMessageBody
  senderName: string
  senderType: 'user' | 'app'
  sentAt: string
  summary: string
}

export type ClientForwardBundleMessageBody = {
  itemCount: number
  items: ClientForwardBundleItem[]
  type: 'forward_bundle'
}

export type ClientSystemEventUserRef = {
  displayName: string
  id: string
}

export type ClientSystemEventMessageBody =
  | {
      event: 'friendship_created'
      type: 'system_event'
    }
  | {
      event: 'group_members_invited'
      invitees: ClientSystemEventUserRef[]
      inviter: ClientSystemEventUserRef
      type: 'system_event'
    }
  | {
      actor: ClientSystemEventUserRef
      event:
        | 'group_avatar_updated'
        | 'group_member_joined'
        | 'group_member_left'
        | 'message_revoked'
        | 'topic_closed'
      type: 'system_event'
    }
  | {
      actor: ClientSystemEventUserRef
      event: 'group_visibility_changed'
      type: 'system_event'
      visibility: 'private' | 'public'
    }
  | {
      actor: ClientSystemEventUserRef
      event: 'group_member_removed'
      target: ClientSystemEventUserRef
      type: 'system_event'
    }
  | {
      actor: ClientSystemEventUserRef
      event: 'group_member_role_updated'
      role: 'admin' | 'member'
      target: ClientSystemEventUserRef
      type: 'system_event'
    }
  | {
      actor: ClientSystemEventUserRef
      announcement: string
      event: 'group_announcement_updated'
      type: 'system_event'
    }
  | {
      actor: ClientSystemEventUserRef
      event: 'group_name_updated'
      name: string
      type: 'system_event'
    }

export type PendingBody =
  | {
      type: 'entity_card'
      entityType: 'user' | 'app' | 'group' | 'project' | 'task'
      entityId: string
    }
  | { type: 'link'; url: string; title?: never }
  | { type: 'system'; content?: string }
  | {
      type: 'file' | 'image' | 'video' | 'voice'
      fileId?: never
      name?: string
      sizeBytes?: number
      contentType?: string
      durationMs?: number
      caption?: string
      captionType?: ImageCaptionType
      transcript?: string
    }

function positiveInteger(raw: unknown) {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined
}
function duration(raw: unknown) {
  const n = positiveInteger(typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw)
  return n && n <= 60000 ? n : undefined
}
function captionFields(body: Record<string, unknown>) {
  const caption = asString(body.caption)?.trim()
  return caption
    ? {
        caption,
        captionType: body.caption_type === 'markdown' ? ('markdown' as const) : ('text' as const),
      }
    : {}
}

export function readPendingBody(body: Record<string, unknown>): PendingBody | undefined {
  const { type, entity_type: entityType, entity_id: entityId } = body
  if (type === 'system') return { type, content: asString(body.content) }
  if (
    type === 'entity_card' &&
    typeof entityId === 'string' &&
    entityId &&
    (entityType === 'user' ||
      entityType === 'app' ||
      entityType === 'group' ||
      entityType === 'project' ||
      entityType === 'task')
  )
    return { type, entityType, entityId }
  if (type === 'link' && typeof body.url === 'string' && body.url && body.title === undefined)
    return { type, url: body.url }
  if (
    body.file_id !== undefined ||
    (type !== 'video' && type !== 'image' && type !== 'file' && type !== 'voice')
  )
    return undefined
  const sizeBytes = positiveInteger(body.size_bytes),
    name = asString(body.name),
    contentType = asString(body.content_type)
  if (body.size_bytes !== undefined && !sizeBytes) return undefined
  if (type === 'voice') {
    const durationMs = duration(body.duration_ms)
    if (!durationMs) return undefined
    return {
      type,
      durationMs,
      sizeBytes,
      name,
      contentType,
      transcript: asString(body.transcript)?.trim() ?? '',
    }
  }
  if (!name || !sizeBytes) return undefined
  return { type, sizeBytes, name, contentType, ...captionFields(body) }
}

function normalizeMedia(
  body: Record<string, unknown>,
  type: 'image' | 'video' | 'file' | 'voice',
):
  | ClientFileMessageBody
  | ClientImageMessageBody
  | ClientVideoMessageBody
  | ClientVoiceMessageBody {
  const fileId = asString(body.file_id)
  if (!fileId) throw Error('invalid_file_id')
  const sizeBytes = positiveInteger(body.size_bytes),
    name = asString(body.name),
    contentType = body.content_type
  if (type === 'image') {
    const image: ClientImageMessageBody = { type, fileId, ...captionFields(body) }
    const width = positiveInteger(body.width),
      height = positiveInteger(body.height)
    if (width) image.width = width
    if (height) image.height = height
    return image
  }
  if (type === 'file' && name !== undefined && (sizeBytes || body.size_bytes === 0))
    return { type, fileId, sizeBytes: sizeBytes ?? 0, name }
  if (
    type === 'video' &&
    name &&
    sizeBytes &&
    (contentType === 'video/mp4' || contentType === 'video/webm')
  )
    return { type, fileId, sizeBytes, name, contentType, ...captionFields(body) }
  const durationMs = typeof body.duration_ms === 'number' ? duration(body.duration_ms) : undefined
  if (
    type === 'voice' &&
    sizeBytes &&
    durationMs &&
    (contentType === 'audio/mp4' || contentType === 'audio/webm')
  ) {
    return {
      type,
      fileId,
      sizeBytes,
      contentType,
      durationMs,
      durationMS: durationMs,
      transcript: asString(body.transcript)?.trim() ?? '',
    }
  }
  throw Error('invalid_message_body')
}
const MAX_FORWARD_BUNDLE_DEPTH = 5
const MAX_FORWARD_BUNDLE_ITEMS = 50
export type ConfirmedBody =
  | ClientForwardableMessageBody
  | ClientChoiceMessageBody
  | ClientSystemEventMessageBody
// 没有表情渲染器的宿主必须连同嵌套转发一起降级，不能静默丢掉部分消息。
type WithoutStickers =
  | Exclude<ConfirmedBody, ClientStickerMessageBody | ClientForwardBundleMessageBody>
  | {
      type: 'forward_bundle'
      itemCount: number
      items: Array<
        Omit<ClientForwardBundleItem, 'body'> & {
          body: Exclude<WithoutStickers, ClientChoiceMessageBody | ClientSystemEventMessageBody>
        }
      >
    }
export function readConfirmedBody(
  raw: unknown,
  options: { stickers: false },
): WithoutStickers | undefined
export function readConfirmedBody(raw: unknown): ConfirmedBody | undefined
export function readConfirmedBody(
  raw: unknown,
  options?: { stickers: boolean },
): ConfirmedBody | undefined {
  try {
    return normalizeMessageBody(raw, 0, { leaves: 0 }, options?.stickers !== false)
  } catch {
    return undefined
  }
}

function normalizeMessageBody(
  value: unknown,
  forwardBundleDepth: number,
  budget: { leaves: number },
  stickers: boolean,
): ConfirmedBody {
  const body = asRecord(value)
  const type = asString(body?.type)

  if (!body || !type) {
    throw new Error('invalid_message_body')
  }

  if (type !== 'forward_bundle' && ++budget.leaves > MAX_FORWARD_BUNDLE_ITEMS)
    throw Error('invalid_forward_count')
  if (
    type === 'sticker' &&
    stickers &&
    typeof body.sticker_id === 'string' &&
    body.sticker_id.trim()
  )
    return { type, stickerId: body.sticker_id }
  if (type === 'text' || type === 'markdown') {
    const content = asString(body.content)
    if (content === undefined) throw new Error('invalid_message_body')
    return { content, type }
  }

  if (type === 'ui') {
    const ui = readUIMessage(body)
    if (ui) return ui
    // A future UI item falls back individually without hiding its siblings.
    if (forwardBundleDepth > 0)
      return {
        type: 'unsupported',
        summary:
          typeof body.summary === 'string' ? body.summary : '暂不支持查看该消息，请升级客户端',
      }
    throw new Error('invalid_ui_message')
  }

  if (type === 'choice') {
    const content = asString(body.content)
    const contentType = asString(body.content_type)
    const selection = asString(body.selection)
    const options = Array.isArray(body.options) ? body.options : null
    if (
      !content?.trim() ||
      (contentType !== 'text' && contentType !== 'markdown') ||
      (selection !== 'single' && selection !== 'multiple') ||
      !options ||
      options.length < 2 ||
      options.length > 20
    ) {
      throw new Error('invalid_message_body')
    }
    const normalizedOptions = options.map((candidate) => {
      const option = asRecord(candidate)
      const id = asString(option?.id)
      const label = asString(option?.label)
      if (!option || !id || !label) throw new Error('invalid_message_body')
      return { id, label }
    })
    if (new Set(normalizedOptions.map((option) => option.id)).size !== normalizedOptions.length) {
      throw new Error('invalid_message_body')
    }
    return {
      content,
      contentType,
      options: normalizedOptions,
      selection,
      type,
    }
  }

  if (type === 'link') {
    const title = asString(body.title)
    const url = asString(body.url)
    if (title === undefined || url === undefined) throw new Error('invalid_message_body')
    return { title, type, url }
  }

  if (type === 'card') {
    const meeting = normalizeMeetingCard(body)
    if (meeting) return meeting
    const description = asString(body.description)
    const title = asString(body.title)
    const url = asString(body.url)
    if (description === undefined || title === undefined || url === undefined) {
      throw new Error('invalid_message_body')
    }
    return { description, title, type, url, ...normalizeDocumentCardMetadata(body) }
  }

  if (type === 'chart') {
    return normalizeChartMessageBody(body)
  }

  if (type === 'file' || type === 'image' || type === 'video' || type === 'voice')
    return normalizeMedia(body, type)

  if (type === 'forward_bundle') {
    return normalizeForwardBundle(body, forwardBundleDepth, budget, stickers)
  }

  if (type === 'system_event') {
    return normalizeSystemEvent(body)
  }

  throw new Error('invalid_message_body')
}

function normalizeForwardBundle(
  body: Record<string, unknown>,
  depth: number,
  budget: { leaves: number },
  stickers: boolean,
): ClientForwardBundleMessageBody {
  const itemCount = asNumber(body.item_count)
  const items = Array.isArray(body.items) ? body.items : null

  if (
    depth >= MAX_FORWARD_BUNDLE_DEPTH ||
    !itemCount ||
    itemCount > MAX_FORWARD_BUNDLE_ITEMS ||
    !items ||
    items.length !== itemCount
  ) {
    throw new Error('invalid_message_body')
  }

  return {
    itemCount,
    items: items.map((value) => {
      const item = asRecord(value)
      const senderName = asString(item?.sender_name)?.trim()
      const senderType = asString(item?.sender_type)
      const sentAt = asString(item?.sent_at)
      const summary = asString(item?.summary)
      const itemBody = normalizeMessageBody(
        asRecord(item?.body)?.type === 'ui' && !readUIMessage(item?.body)
          ? { ...asRecord(item?.body), summary }
          : item?.body,
        depth + 1,
        budget,
        stickers,
      )

      if (
        !item ||
        !senderName ||
        (senderType !== 'user' && senderType !== 'app') ||
        !sentAt ||
        summary === undefined ||
        itemBody.type === 'system_event' ||
        itemBody.type === 'choice'
      ) {
        throw new Error('invalid_message_body')
      }

      return { body: itemBody, senderName, senderType, sentAt, summary }
    }),
    type: 'forward_bundle',
  }
}

function normalizeSystemEvent(body: Record<string, unknown>): ClientSystemEventMessageBody {
  const event = asString(body.event)

  if (event === 'friendship_created') {
    return { event, type: 'system_event' }
  }

  if (event === 'group_members_invited') {
    const inviter = normalizeSystemUser(body.inviter)
    const invitees = Array.isArray(body.invitees) ? body.invitees.map(normalizeSystemUser) : null
    if (!inviter || !invitees || invitees.some((invitee) => !invitee)) {
      throw new Error('invalid_message_body')
    }
    return {
      event,
      invitees: invitees as ClientSystemEventUserRef[],
      inviter,
      type: 'system_event',
    }
  }

  const actor = normalizeSystemUser(body.actor)
  if (!actor) throw new Error('invalid_message_body')

  if (
    event === 'group_avatar_updated' ||
    event === 'group_member_joined' ||
    event === 'group_member_left' ||
    event === 'message_revoked' ||
    event === 'topic_closed'
  ) {
    return { actor, event, type: 'system_event' }
  }

  if (event === 'group_visibility_changed') {
    return {
      actor,
      event,
      type: 'system_event',
      visibility: body.visibility === 'public' ? 'public' : 'private',
    }
  }

  if (event === 'group_member_removed') {
    const target = normalizeSystemUser(body.target)
    if (!target) throw new Error('invalid_message_body')
    return { actor, event, target, type: 'system_event' }
  }

  if (event === 'group_member_role_updated') {
    const target = normalizeSystemUser(body.target)
    const role = body.role
    if (!target || (role !== 'admin' && role !== 'member')) {
      throw new Error('invalid_message_body')
    }
    return { actor, event, role, target, type: 'system_event' }
  }

  if (event === 'group_announcement_updated') {
    const announcement = asString(body.announcement)
    if (announcement === undefined) throw new Error('invalid_message_body')
    return { actor, announcement, event, type: 'system_event' }
  }

  if (event === 'group_name_updated') {
    const name = asString(body.name)
    if (name === undefined) throw new Error('invalid_message_body')
    return { actor, event, name, type: 'system_event' }
  }

  throw new Error('invalid_message_body')
}

function normalizeSystemUser(value: unknown): ClientSystemEventUserRef | null {
  const user = asRecord(value)
  const displayName = asString(user?.display_name)
  const id = asString(user?.id)
  return user && displayName && id ? { displayName, id } : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown) {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
