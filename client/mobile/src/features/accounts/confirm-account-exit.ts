import { Alert, AppState } from "react-native"
import type { ConfirmExit } from "@/application/session/account-exit"

export const confirmAccountExit: ConfirmExit = ({ account, current, next, canRevoke }) => {
  if (AppState.currentState !== "active") return Promise.resolve("cancel")
  const identity = (row: typeof account) =>
    (row.user.email?.trim() || row.user.name) + "（" + row.serverUrl + "）"
  const message = [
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
  return new Promise((resolve) => {
    const choose = (choice: "logout" | "remove") =>
      resolve(AppState.currentState === "active" ? choice : "cancel")
    Alert.alert(
      "退出此账号？",
      message,
      [
        { text: "取消", style: "cancel", onPress: () => resolve("cancel") },
        { text: "仅移除本机", onPress: () => choose("remove") },
        ...(canRevoke
          ? [
              {
                text: next ? "登出并切换" : "确认登出",
                style: "destructive" as const,
                onPress: () => choose("logout"),
              },
            ]
          : []),
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    )
  })
}
