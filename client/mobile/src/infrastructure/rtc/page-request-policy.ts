export function allowedMeetingPageRequest(
  path: unknown,
  method = "GET",
): path is string {
  if (
    typeof path !== "string" ||
    path.length > 4096 ||
    path.includes("\\") ||
    path.includes("#")
  )
    return false
  const url = new URL(path, "https://meeting.invalid")
  if (url.origin !== "https://meeting.invalid" || !path.startsWith("/api/v1/"))
    return false
  if (url.pathname === "/api/v1/preferences")
    return ["GET", "PATCH"].includes(method) && !url.search
  if (/^\/api\/v1\/directory\/(users|groups)$/.test(url.pathname))
    return method === "GET"
  if (url.pathname === "/api/v1/conversations/direct")
    return method === "POST" && !url.search
  if (url.pathname === "/api/v1/scheduled-meetings")
    return ["GET", "POST"].includes(method) && !url.search
  if (url.pathname === "/api/v1/join-contexts")
    return method === "POST" && !url.search
  if (/^\/api\/v1\/join-contexts\/[a-f0-9-]{36}$/i.test(url.pathname))
    return method === "GET" && !url.search
  if (/^\/api\/v1\/meetings\/[a-f0-9-]{36}\/share-link$/i.test(url.pathname))
    return ["GET", "POST", "PATCH", "DELETE"].includes(method) && !url.search
  return (
    method === "POST" &&
    /^\/api\/v1\/meetings\/[a-f0-9-]{36}\/invite$/i.test(url.pathname) &&
    !url.search
  )
}
