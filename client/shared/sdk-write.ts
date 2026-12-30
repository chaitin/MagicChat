// 仅解释 SDK 已给出的执行证据。undefined 表示旧异常或应用层错误，交由各入口保守处理。
export function sdkWriteNeedsReview(error: unknown): boolean | undefined {
  const info = error as { execution?: string; recovery?: string } | null
  if (info?.recovery === "reconcile") return true
  if (info?.execution === "not_started" || info?.execution === "rejected") return false
  if (info?.execution === "unknown" || info?.recovery === "retry_with_same_key") return true
  return undefined
}
