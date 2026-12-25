import { useCallback, useRef, useState } from "react"
import { AppState } from "react-native"
import { useFocusEffect } from "expo-router"
import type { ConfirmExit } from "@/application/session/account-exit"
import { XGUIActionSheet } from "@/xgui"

type Decision = Awaited<ReturnType<ConfirmExit>>
type ExitRequest = { resolve: (value: Decision) => void }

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

  const confirmAccountExit: ConfirmExit = () => {
    if (!focused.current || pending.current || AppState.currentState !== "active") return Promise.resolve("cancel")
    return new Promise<Decision>((resolve) => {
      const next = { resolve }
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
  const logout = {
    label: "退出登录",
    destructive: true,
    deferUntilClosed: true,
    onBeforePress: () => { choosing.current = true },
    onPress: () => finish("logout"),
  }
  const exitSheet = request ? (
    <XGUIActionSheet
      open={open}
      actions={[logout]}
      onOpenChange={setOpen}
      onAnimationComplete={(shown) => {
        if (!shown && !choosing.current) finish("cancel")
      }}
    />
  ) : null
  return { confirmAccountExit, exitSheet }
}
