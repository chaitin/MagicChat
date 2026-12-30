import type { HandoffProgress, HandoffStage } from "./account-handoff"

// 只接受独立的进度库。宿主在整次交接中持有专用运行锁，不跨网络操作持有业务库事务。
type Journal = {
  exec: (sql: string) => Promise<void>
  first: (sql: string, ...args: string[]) => Promise<{ stage?: string } | null>
  changes: (sql: string, ...args: string[]) => Promise<number>
}

const next: Partial<Record<HandoffStage, HandoffStage>> = {
  legacy: "freezing",
  freezing: "building",
  building: "rebuilt",
  rebuilt: "verified",
  verified: "sdk",
}

export async function openHandoffJournal(log: Journal, source: string, currentSource: () => Promise<string>) {
  if (!/^[a-f0-9]{64}$/.test(source)) throw Error("无效的预检快照")
  await log.exec(
    "CREATE TABLE IF NOT EXISTS progress (account TEXT PRIMARY KEY, source TEXT NOT NULL, stage TEXT NOT NULL)",
  )
  if (await log.first("SELECT stage FROM progress WHERE source<>? LIMIT 1", source))
    throw Error("预检快照已变化")
  return async (accountKey: string, targetExists: boolean): Promise<HandoffProgress> => {
    if (!/^[a-f0-9]{64}$/.test(accountKey)) throw Error("无效的账号键")
    const row = await log.first("SELECT stage FROM progress WHERE account=? AND source=?", accountKey, source)
    if (!row && targetExists) throw Error("目标已有非演练库")
    if (row && !["freezing", "building", "rebuilt", "verified", "sdk"].includes(row.stage ?? ""))
      throw Error("未知断点")
    let stage = (row?.stage ?? "legacy") as HandoffStage
    if (stage === "freezing" && targetExists) throw Error("目标库状态冲突")
    if (["rebuilt", "verified", "sdk"].includes(stage) && !targetExists) throw Error("断点对应的新库丢失")
    return {
      accountKey,
      get stage() {
        return stage
      },
      async advance(from, to) {
        if (from !== stage || next[from] !== to) throw Error("交接状态冲突")
        if ((await currentSource()) !== source) throw Error("预检快照已变化")
        const changed =
          from === "legacy"
            ? await log.changes(
                "INSERT OR IGNORE INTO progress(account,source,stage) VALUES (?,?,?)",
                accountKey,
                source,
                to,
              )
            : await log.changes(
                "UPDATE progress SET stage=? WHERE account=? AND source=? AND stage=?",
                to,
                accountKey,
                source,
                from,
              )
        if (changed !== 1) throw Error("交接状态冲突")
        stage = to
      },
    }
  }
}
