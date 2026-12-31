export type MeetingLaunch = {
  url: string;
  enabled: boolean;
  identity_origin: string;
};
export type MeetingLaunchRequest = <T>(path: string) => Promise<T>;
export function meetingPageURL(
  origin: string,
  path = "/",
  params?: Record<string, string>,
) {
  const base = new URL(origin);
  if (
    !["https:", "http:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/"
  )
    throw new Error("会议地址无效");
  if (
    path !== "/" &&
    path !== "/calls/new" &&
    !/^\/meetings\/[a-f0-9-]{36}$/i.test(path)
  )
    throw new Error("会议入口无效");
  if (
    path === "/calls/new" &&
    (!/^[a-f0-9-]{36}$/i.test(params?.conversation_id ?? "") ||
      (params?.media_mode !== undefined && params.media_mode !== "audio") ||
      params?.settings !== undefined)
  )
    throw new Error("私聊通话入口无效");
  const target = new URL(path, base);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (
      ((key === "conversation_id" ||
        (key === "account_id" && path === "/calls/new")) &&
        /^[a-f0-9-]{36}$/i.test(value)) ||
      (key === "media_mode" && ["audio", "video"].includes(value)) ||
      (key === "action" && path === "/" && ["schedule", "join"].includes(value)) ||
      (key === "settings" && value === "1")
    )
      target.searchParams.set(key, value);
    else throw new Error("会议入口参数无效");
  }
  return target.href;
}
