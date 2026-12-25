import { prepareProduct } from "../../../modules/magicchat-sdk"

// 原生协议分为检查和执行两步。只有本次检查明确发现旧数据或未完成的清理，才执行固定范围的清理。
export async function prepareProductStorage(isCurrent: () => boolean) {
  const state = await prepareProduct(false)
  if (state === "ready") return true
  if ((state !== "consent" && state !== "interrupted") || !isCurrent()) return false
  return (await prepareProduct(true)) === "ready"
}
