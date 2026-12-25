export type Reauth = { serverId: string; url: string; email: string }
export type AccountFeedback = {
  status: string
  reauth?: Reauth
  busy: boolean
}
export const initialFeedback: AccountFeedback = { status: "", busy: false }

export type CommandResult =
  | { kind: "closed"; status: string; reauth?: Reauth }
  | { kind: "reauth"; reauth: Reauth }
  | { kind: "notice"; status: string }
  | { kind: "failed"; status: string }

type Event = CommandResult | { kind: "started" | "finished" | "bound" }

// 这里只保存操作反馈。活动账号、凭据和引擎仍由 SDK 管理。
export function accountFeedback(state: AccountFeedback, event: Event): AccountFeedback {
  switch (event.kind) {
    case "started":
      return { ...state, busy: true, status: "" }
    case "finished":
      return { ...state, busy: false }
    case "bound":
      return { ...state, reauth: undefined }
    case "reauth":
      return { ...state, reauth: event.reauth, status: "请重新验证此账号。" }
    case "closed":
      return { ...state, reauth: event.reauth, status: event.status }
    case "notice":
    case "failed":
      return { ...state, status: event.status }
  }
}
