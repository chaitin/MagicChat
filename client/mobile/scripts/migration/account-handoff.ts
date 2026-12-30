import { normalizeServerUrl } from "@/core/server-model"

// 调用方须先取得该账号的独占运行锁。交接记录和业务数据分开持久化，不保存任何凭据。
export type HandoffStage = "legacy" | "freezing" | "building" | "rebuilt" | "verified" | "sdk"
export type HandoffIdentity = Readonly<{ key: string; serverId: string; serverUrl: string; userId: string }>
export type HandoffProgress = {
  accountKey: string
  stage: HandoffStage
  advance: (from: HandoffStage, to: HandoffStage) => void | Promise<void>
}

export function accountOwner(stage: HandoffStage) {
  return stage === "legacy" || stage === "sdk" ? stage : null
}

export async function handoffAccount<T>({
  identity,
  revalidate,
  progress,
  drainLegacy,
  rebuild,
  verify,
  confirm,
}: {
  identity: HandoffIdentity
  revalidate: () => Promise<HandoffIdentity>
  progress: HandoffProgress
  drainLegacy: () => Promise<void>
  rebuild: () => Promise<void>
  verify: () => Promise<T>
  confirm: (result: T) => Promise<boolean>
}) {
  const { key, serverId, serverUrl, userId } = identity
  const url = new URL(serverUrl)
  if (
    progress.accountKey !== key ||
    !/^[0-9a-f]{64}$/.test(key) ||
    !serverId.trim() ||
    serverId !== serverId.trim() ||
    serverId.startsWith("sdk-debug:") ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    normalizeServerUrl(serverUrl) !== serverUrl ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(userId)
  )
    throw Error("交接身份无效")
  let stage = progress.stage
  if (!["legacy", "freezing", "building", "rebuilt", "verified", "sdk"].includes(stage))
    throw Error("未知交接状态")
  async function advance(next: HandoffStage) {
    await progress.advance(stage, next)
    stage = next
  }
  if (stage === "legacy") await advance("freezing")
  // 先持久化停用标志再等旧操作完成。中断后不能靠“最近账号”重新启动旧会话。
  if (stage !== "sdk") await drainLegacy()
  if (stage === "freezing") await advance("building")
  if (stage === "building") {
    await rebuild()
    await advance("rebuilt")
  }
  const result = await verify()
  if (stage === "rebuilt") await advance("verified")
  if (stage === "verified") {
    if (!(await confirm(result))) throw Error("交接未确认")
    // 离线复核或确认弹窗之后，原会话可能已失效。最终核验不能改用最近账号或旧快照。
    const actual = await revalidate()
    if (
      actual.key !== key ||
      actual.serverId !== serverId ||
      actual.serverUrl !== serverUrl ||
      actual.userId !== userId
    )
      throw Error("交接身份已变化")
    await advance("sdk")
  }
  return result
}
