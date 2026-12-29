const projectPath = /^\/projects\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i

export function projectIdFromCardURL(url: string) {
  const match = projectPath.exec(url)
  return match && match[0] === url ? match[1].toLowerCase() : undefined
}

export function normalizeSingleLinkMessageURL(content: string) {
  const value = content.trim()
  if (!value || /\s/.test(value)) return null
  const candidate = value.toLowerCase().startsWith("www.") ? `https://${value}` : value
  try {
    const url = new URL(candidate)
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null
    return url.toString()
  } catch {
    return null
  }
}
