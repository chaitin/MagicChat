export type Reauth = { serverId: string; url: string; email: string }
export type AccountFeedback = {
  automatic: boolean
  status: string
  reauth?: Reauth
  busy: boolean
}
export const initialFeedback: AccountFeedback = { automatic: false, status: "", busy: false }

export type CommandResult =
  | { kind: "automatic"; enabled: boolean }
  | { kind: "closed"; status: string; reauth?: Reauth }
  | { kind: "reauth"; reauth: Reauth }
  | { kind: "notice"; status: string }
  | { kind: "failed"; status: string; disableAuto?: boolean }

type Event = CommandResult | { kind: "started" | "finished" | "bound" | "unbound" }

// 这里仅投影应用层授权与操作反馈。活动账号、凭据和引擎仍由 SDK 管理。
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
    case "unbound":
      return { ...state, automatic: false }
    case "automatic":
      return { ...state, automatic: event.enabled }
    case "closed":
      return { ...state, automatic: false, reauth: event.reauth, status: event.status }
    case "notice":
      return { ...state, status: event.status }
    case "failed":
      return { ...state, status: event.status, automatic: event.disableAuto ? false : state.automatic }
  }
}
