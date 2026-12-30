export const builtinAssistantAppId = "00000000-0000-0000-0000-000000000001"
export const builtinAssistantDefaultName = "茉莉"

export type MentionTarget = {
  id: string
  type: "user" | "app" | "all"
}

export type MentionLabelResolver = (target: MentionTarget) => string | undefined

export function encodeMentions(
  value: string,
  mentions: import("./sdk-compose").ChatDraft["mentions"],
) {
  let content = value
  for (const mention of [...mentions].sort((left, right) => right.start - left.start)) {
    if (value.slice(mention.start, mention.end) !== "@" + mention.label) continue
    const token =
      mention.targetType === "all"
        ? "{(@user/all)}"
        : "{(@" + mention.targetType + "/" + mention.id + ")}"
    content = content.slice(0, mention.start) + token + content.slice(mention.end)
  }
  return content
}

// 和服务端一致：按去除首尾空白后、已展开提及的 Unicode 码点计数。
export function messageLengthError(content: string) {
  const count = Array.from(content.trim()).length
  return count > 5000
    ? `消息最多 5000 个字符（含 @ 提及标记），请删减 ${count - 5000} 个字符或分开发送`
    : ""
}

export type MentionPart =
  | { type: "text"; text: string }
  | { type: "mention"; id: string; targetType: MentionTarget["type"]; label: string }

const uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
const tokenPattern = new RegExp(
  `\\{\\(@(?:(user)/(all)|(user|app)/(${uuid}))\\)\\}|\\{\\{@(all|${uuid})\\}\\}`,
  "g",
)

export function parseMentionTemplate(content: string, resolveLabel: MentionLabelResolver) {
  const parts: MentionPart[] = []
  let cursor = 0
  for (const match of content.matchAll(tokenPattern)) {
    const index = match.index ?? 0
    if (index > cursor) parts.push({ type: "text", text: content.slice(cursor, index) })
    const simple = match[5]
    const targetType =
      match[2] === "all" || simple === "all" ? "all" : ((match[3] || "user") as "user" | "app")
    const id = targetType === "all" ? "all" : (match[4] || simple).toLowerCase()
    parts.push({
      type: "mention",
      id,
      targetType,
      label: resolveMentionLabel({ id, type: targetType }, resolveLabel),
    })
    cursor = index + match[0].length
  }
  if (cursor < content.length) parts.push({ type: "text", text: content.slice(cursor) })
  return parts.length > 0 ? parts : [{ type: "text" as const, text: content }]
}

export function formatMentionText(content: string, resolveLabel: MentionLabelResolver) {
  return parseMentionTemplate(content, resolveLabel)
    .map((part) => (part.type === "text" ? part.text : part.label))
    .join("")
}

function resolveMentionLabel(target: MentionTarget, resolveLabel: MentionLabelResolver) {
  if (target.type === "all") return "@所有人"
  const label = resolveLabel(target)?.trim()
  return label ? `@${label}` : target.type === "app" ? "@应用" : "@用户"
}
