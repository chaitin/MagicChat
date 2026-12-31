/** UI wording for stable SDK errors; protocol codes remain available to callers. */
export function integrationErrorMessage(error: unknown, fallback = '服务暂不可用，请重试'): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (typeof code === 'string') {
    const messages: Record<string,string> = {
      closed: '操作已取消，请重新打开',
      stale_account: '账号已切换，请重新打开',
      account_mismatch: '登录账号已变化，请重新登录',
      unauthorized: '登录已过期，请重新登录',
      authentication_required: '会议登录已过期，请重试',
      meeting_disabled: '会议服务尚未配置',
      integration_disabled: '此文档集成未配置或已停用',
      invalid_documents: '文档服务配置无效',
      invalid_origin: '服务地址配置无效',
      invalid_resource: '文档地址无效',
      operation_pending: '上次操作仍在确认，请稍后重试',
      worker_failure: '客户端内核无法启动，请重新打开应用',
      network: '网络连接失败，请稍后重试',
      timeout: '请求超时，请重试',
    }
    return messages[code] ?? fallback
  }
  return error instanceof Error ? error.message : fallback
}
