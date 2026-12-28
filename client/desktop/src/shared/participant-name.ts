// 占位文案只用于最终显示，不能作为已解析的姓名阻止资料补全。
const placeholders = new Set(["成员", "用户", "应用", "未知用户", "未知应用", "联系人"])

export function participantName(id: string, ...candidates: unknown[]) {
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue
    const name = candidate.trim()
    if (name && !placeholders.has(name) && name.toLowerCase() !== id.toLowerCase()) return name
  }
}

export function participantKey(type: "user" | "app" | "all", id: string) {
  return type + ":" + id.toLowerCase()
}

export function participantFallback(type?: string) {
  return type === "app" ? "应用" : "成员"
}
