/** Meeting identities are principals; account IDs are only used for account lookups. */
export type ParticipantKind = "user" | "guest"
export type ParticipantReference = {
  principal_id?: string
  participant_id?: string
  user_id?: string
  kind?: ParticipantKind
  display_name?: string
  name?: string
}
export function participantID(value: ParticipantReference): string {
  return value.participant_id ?? value.principal_id ?? value.user_id ?? ""
}
export function participantName(value: ParticipantReference): string {
  return (
    value.display_name ||
    value.name ||
    (value.kind === "guest" ? "访客" : "成员")
  )
}
export function participantIsGuest(value: ParticipantReference): boolean {
  return value.kind === "guest"
}
export function protocolErrorMessage(code: string): string {
  const messages: Record<string, string> = {
    capacity_reached: "会议人数已满",
    meeting_locked: "会议已锁定",
    share_inactive: "会议链接已失效，请联系主持人",
    join_context_expired: "准备页面已过期，请重新打开会议链接",
    guests_disabled: "主持人已关闭匿名参会，请使用账号登录",
    invalid_guest_name: "请输入 1–40 个字符的名称，且不包含控制字符",
    takeover_required: "此身份已在其他设备参会，请显式接管",
    authentication_required: "登录已失效，请重新登录",
    identity_unavailable: "身份服务暂不可用，请稍后重试",
    forbidden: "当前身份没有参会权限",
    busy: "当前账号正在其他会议或通话中",
  }
  return messages[code] ?? "操作失败，请刷新状态后重试"
}
export function participantMatches(
  value: ParticipantReference,
  actor: string,
): boolean {
  return (
    participantID(value) === actor ||
    (value.kind !== "guest" && value.user_id === actor)
  )
}
