export function sdkError(error: unknown) {
  const code = error instanceof Error ? error.message : ""
  switch (code) {
    case "account_busy":
      return "当前浏览器已有聊天窗口，请关闭后重试"
    case "web_storage_unavailable":
      return "无法打开本地消息库，请使用支持 OPFS 的浏览器并通过 HTTPS 访问"
    case "unauthorized":
      return "账号或登录凭据无效，请重新登录"
    case "rate_limited":
      return "请求过于频繁，请稍后再试"
    case "network":
    case "offline":
      return "当前无法连接服务器，请检查网络后重试"
    default:
      return "操作未完成，请重试"
  }
}
