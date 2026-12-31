export function meetingOrigin(raw: string): string {
  const url = new URL(raw)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    raw.includes("\\") ||
    (url.protocol !== "https:" && url.protocol !== "http:")
  )
    throw new Error("会议服务地址无效")
  return url.origin
}
