// 只展示固定文案，不能把服务端返回的任意错误码、原生异常或请求内容带到界面。
const reasons = new Map([
  ["invalid_email", "请输入有效的邮箱地址。"],
  ["invalid_secret", "请检查密码或 8 位数字验证码。"],
  ["invalid_code", "验证码无效或已过期，请重新获取。"],
  ["invalid_request", "请求未被接受，请检查后重试。"],
  ["deactivation_uncertain", "未能确认注销结果，已关闭本次连接。请先核对账号状态，不要重复提交。"],
  ["deactivation_cleanup", "账号已注销，但本机登录清理未完成。请从账号列表移除该记录。"],
  ["rate_limited", "操作过于频繁，请稍后重试。"],
  ["method_disabled", "服务器未开启这种登录方式。"],
  ["invalid_server", "请检查服务器的 HTTPS 地址。"],
  ["unauthorized", "服务器拒绝了身份验证。"],
  ["account_mismatch", "返回的用户与登录账号不一致。"],
  ["expired_session", "服务器返回的会话已过期，请核对设备和服务器时间。"],
  ["invalid_session", "原生会话字段不完整或格式不正确。"],
  ["bad_response", "服务器响应格式不正确。"],
  ["network", "网络请求失败或服务器暂不可用。"],
  ["offline", "当前离线，请恢复联网后重试。"],
  ["timeout", "请求超时，请检查网络连接。"],
  ["cancelled", "操作已取消。"],
  ["account_busy", "该账号的引擎正在使用中。"],
  ["account_changed", "登录状态已经变化，请刷新账号列表后重新确认。"],
  ["saved_logout_unavailable", "当前无法远程登出此账号，可联网并更新应用后重试。"],
  ["account_not_found", "当前服务器没有这条测试登录记录，请重新登录。"],
  ["auto_account_unavailable", "未能核实本机登录记录，下次启动可能需要手动选择账号。"],
  ["auto_save_failed", "未能记住当前账号，下次启动请手动选择账号。"],
  ["auto_clear_failed", "未能清除上次启动的账号记录，请检查本机存储后重试。"],
  ["auth_expired", "测试登录已失效，请重新登录。"],
  ["invalid_account", "原生模块返回的账号标识无效。"],
  ["sdk_account_key_failed", "原生模块计算账号标识失败。"],
  ["mobile_open_failed", "原生引擎初始化失败，请检查本地存储。"],
  ["mobile_failure", "原生引擎或桥接调用失败。"],
  ["storage", "本机存储读写失败，草稿可能未保存，请检查存储空间。"],
  ["draft_changed", "草稿内容已变化，请核对后再发送。"],
  ["history_blocked", "本机历史数据未能安全隔离，已停止使用。请检查存储空间，联网后重新打开该账号。"],
  ["sdk_close_unconfirmed", "无法确认旧连接已关闭，已停止账号交接。请完全关闭应用后重试。"],
  ["local_logout_unconfirmed", "未能确认此账号的本机登录已移除。请检查存储并在账号管理中复核。"],
  ["worker_failure", "当前 SDK 实例已停止，请重新打开账号。"],
])

const identityIssues = new Map([
  ["json", "本人接口未返回有效 JSON，请检查服务器地址和网关。"],
  ["data", "本人接口缺少有效的资料对象，请检查服务端版本。"],
  ["size", "本人接口响应超过 128 KiB，请检查服务端返回内容。"],
  ["login_id", "登录响应中的用户 ID 缺失或格式不正确。"],
  ["me_id", "本人资料中的用户 ID 缺失或格式不正确。"],
])

export function isStorageFailure(error: unknown) {
  return (error as { code?: string } | null)?.code === "storage" || (error instanceof Error && error.message === "storage")
}

export function sdkFailureMessage(error: unknown) {
  const { code, loginStage, responseIssue } = (error ?? {}) as {
    code?: string
    loginStage?: string
    responseIssue?: string
  }
  const reason = reasons.get(code ?? "") ?? (error instanceof Error ? reasons.get(error.message) : undefined)
  switch (loginStage) {
    case "request":
      return (
        "登录请求：" + (code === "unauthorized" ? "请检查邮箱和验证码或密码。" : (reason ?? "登录未成功。"))
      )
    case "missing_session":
      return "登录响应：未返回原生会话。请确认服务器已升级，并且网关保留了 X-MagicChat-Native-Session 请求头。"
    case "session":
      return "会话校验：" + (reason ?? "原生会话无效。")
    case "identity":
      return "本人身份复核：" + (identityIssues.get(responseIssue ?? "") ?? reason ?? "无法确认登录身份。")
    default:
      return reason ?? "SDK 操作失败，未识别到已知错误。"
  }
}
