import { useCallback, useRef, useState } from "react"
import { AppState } from "react-native"
import { useFocusEffect } from "expo-router"
import type { ConfirmExit } from "@/application/session/account-exit"
import { XGUIActionSheet } from "@/xgui"

type ExitPlan = Parameters<ConfirmExit>[0]
type Decision = Awaited<ReturnType<ConfirmExit>>

function description({ account, current, next, canRevoke }: ExitPlan) {
  const identity = (row: typeof account) =>
    (row.user.email?.trim() || row.user.name) + "（" + row.serverUrl + "）"
  return [
    identity(account),
    canRevoke
      ? "登出会请求撤销这次登录。仅移除只清除本机登录。两种操作均保留本地消息和草稿。"
      : "当前无法远程登出。仅移除只清除本机登录，保留服务端会话、消息和草稿。",
    next
      ? "确认登出后将尝试切换至「" + identity(next) + "」，并可能继续发送该账号的待发消息。仅移除不会切换。"
      : current
        ? "当前连接将关闭。"
        : "不会切换当前账号。",
  ].join("\n\n")
}

type ExitRequest = { plan: ExitPlan; resolve: (value: Decision) => void }

export function useAccountExitSheet() {
  const [request, setRequest] = useState<ExitRequest | null>(null)
  const [open, setOpen] = useState(false)
  const pending = useRef<ExitRequest | null>(null)
  const focused = useRef(false)
  const choosing = useRef(false)

  useFocusEffect(useCallback(() => {
    focused.current = true
    return () => {
      focused.current = false
      pending.current?.resolve("cancel")
      pending.current = null
      setRequest(null)
      setOpen(false)
    }
  }, []))

  const confirmAccountExit: ConfirmExit = (plan) => {
    if (!focused.current || pending.current || AppState.currentState !== "active") return Promise.resolve("cancel")
    return new Promise<Decision>((resolve) => {
      const next = { plan, resolve }
      pending.current = next
      choosing.current = false
      setRequest(next)
      setOpen(true)
    })
  }

  function finish(choice: Decision) {
    if (!request || pending.current !== request) return
    pending.current = null
    setRequest(null)
    request.resolve(AppState.currentState === "active" ? choice : "cancel")
  }

  // 点击操作也会先关闭菜单，不能把退场动画当作取消。
  const deferred = {
    deferUntilClosed: true,
    onBeforePress: () => { choosing.current = true },
  }
  const remove = { ...deferred, label: "仅移除本机", onPress: () => finish("remove") }
  const logout = {
    ...deferred,
    label: request?.plan.next ? "登出并切换" : "确认登出",
    destructive: true,
    onPress: () => finish("logout"),
  }
  const exitSheet = request ? (
    <XGUIActionSheet
      open={open}
      title="退出登录"
      description={description(request.plan)}
      actions={request.plan.canRevoke ? [remove, logout] : [remove]}
      onOpenChange={setOpen}
      onAnimationComplete={(shown) => {
        if (!shown && !choosing.current) finish("cancel")
      }}
    />
  ) : null
  return { confirmAccountExit, exitSheet }
}
