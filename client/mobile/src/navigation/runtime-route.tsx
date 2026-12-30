import type { ComponentType } from "react"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { useAccountControls, useSessionScope, type AccountControls } from "@/providers/sdk-workspace"
// 未恢复会话或已失权时，不挂载任何业务页面。
export function sessionRoute(Active: ComponentType<{ session: SDKSession }>) {
  return function SessionRoute() {
    const scope = useSessionScope()
    return scope?.session ? <Active session={scope.session} /> : null
  }
}

// 仅设置与注销页面需要订阅账号操作；普通业务页面只订阅当前实例。
export function signedInAccountRoute(Active: ComponentType<{ session: SDKSession; sdk: AccountControls }>) {
  return function SignedInAccountRoute() {
    const sdk = useAccountControls()
    return sdk?.session ? <Active session={sdk.session} sdk={sdk} /> : null
  }
}
