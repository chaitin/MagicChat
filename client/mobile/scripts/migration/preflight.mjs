import { DatabaseSync } from "node:sqlite"
import { statSync } from "node:fs"
import { parseAccountIndex } from "./legacy-index.ts"
import { createServerKey, normalizeServerUrl } from "../../src/data/server-key.ts"
import { inspectResources } from "./resources.mjs"

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// 账号索引的键不含 serverId。不能按邮箱、选中的服务器或列表顺序分配旧缓存。
export function resolveAccounts(accountIndex, servers) {
  const index = parseAccountIndex(accountIndex)
  if (!index || !accountIndex) throw Error("账号索引无效")
  const ids = new Map(),
    urls = new Set()
  for (const { id, url } of servers) {
    if (!id?.trim() || id.trim() !== id || id.length > 256 || id.startsWith("sdk-debug:"))
      throw Error("服务器标识无效")
    const parsed = new URL(url)
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash)
      throw Error("服务器地址不安全")
    const normalized = normalizeServerUrl(url)
    if (ids.has(id) || urls.has(normalized)) throw Error("服务器映射冲突")
    ids.set(id, normalized)
    urls.add(normalized)
  }
  const targets = new Set()
  return index.accounts.map(({ id, serverId, url, userId, status }) => {
    if (ids.get(serverId) !== url || !uuid.test(userId)) throw Error("账号与服务器不匹配")
    if (index.pendingCredentialCleanup.includes(id)) throw Error("账号存在未决清理")
    const target = { serverId, serverUrl: url, userId: userId.toLowerCase() }
    const key = JSON.stringify(target)
    if (targets.has(key)) throw Error("目标账号冲突")
    targets.add(key)
    return {
      target,
      userId,
      serverKey: createServerKey({ id: serverId, url }),
      active: index.activeAccountId === id,
      reauth: status === "reauth-required",
      messages: [],
    }
  })
}

// 这里只识别已核对过的 v7；不跟随未来版本号自动放行，也不执行旧库升级脚本。
export function readLegacy(database, read) {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    db.exec("PRAGMA query_only=ON; BEGIN")
    if (db.prepare("PRAGMA user_version").get().user_version !== 7) throw Error("旧库版本未支持")
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Error("旧库校验失败")
    return read(db)
  } finally {
    db.close()
  }
}

const query = `SELECT m.server_key,m.user_id,m.conversation_id,m.message_id,m.seq,m.payload_json,m.created_at,
  c.conversation_id AS room,c.tombstone_at,c.parent_conversation_id,p.conversation_id AS parent,p.tombstone_at AS parent_removed
  FROM cached_messages m LEFT JOIN cached_conversations c USING(server_key,user_id,conversation_id)
  LEFT JOIN cached_conversations p ON p.server_key=c.server_key AND p.user_id=c.user_id AND p.conversation_id=c.parent_conversation_id`

function classify(row, account, from, until) {
  if (!account) return "未匹配账号"
  if (
    !row.room ||
    row.tombstone_at !== null ||
    (row.parent_conversation_id && (!row.parent || row.parent_removed !== null))
  )
    return "会话已移除或缺失"
  let value
  try {
    value = JSON.parse(row.payload_json)
  } catch {
    return "数据异常"
  }
  const created = Date.parse(row.created_at)
  if (
    !uuid.test(row.message_id) ||
    !uuid.test(row.room) ||
    value?.id !== row.message_id ||
    value.conversationId !== row.room ||
    row.seq !== value.seq ||
    !Number.isSafeInteger(row.seq) ||
    row.seq < 1 ||
    value.createdAt !== row.created_at ||
    !Number.isFinite(created) ||
    !value.body?.type ||
    value.virtualType ||
    (value.sendStatus && value.sendStatus !== "sent")
  )
    return "数据异常"
  if (value.revokedAt || value.body.type === "revoked") return "本地已撤回"
  if (created < from || created >= until) return "在线窗口外"
  const { type, fileId, sizeBytes } = value.body
  const isFile = ["image", "file", "video", "voice"].includes(type)
  if (isFile && !uuid.test(fileId)) return "数据异常"
  // 只带出待对账的身份，不传正文、旧页游标和 clientMessageId，更不能据此发送。
  account.messages.push({
    room: row.room,
    id: row.message_id,
    seq: row.seq,
    ...(isFile ? { file: { type, fileId, sizeBytes } } : {}),
  })
  return "待在线核验"
}

export function preflight(source) {
  const accounts = resolveAccounts(source.accountIndex, source.servers)
  const scopes = new Map(accounts.map((a) => [JSON.stringify([a.serverKey, a.userId]), a]))
  const year = new Date(source.now).getUTCFullYear()
  if (!Number.isInteger(year)) throw Error("预检时间无效")
  const from = Date.UTC(year - 1, 0, 1),
    until = Date.UTC(year + 1, 0, 1)
  const counts = {}
  readLegacy(source.database, (db) => {
    for (const row of db.prepare(query).iterate()) {
      const scope = scopes.get(JSON.stringify([row.server_key, row.user_id]))
      const reason = classify(row, scope, from, until)
      counts[reason] = (counts[reason] ?? 0) + 1
    }
  })
  const report = {
    旧库版本: 7,
    模拟在线起始年: year - 1,
    账号数: accounts.length,
    原标记需重登: accounts.filter((a) => a.reauth).length,
    需重新认证: accounts.length,
    旧库字节: statSync(source.database).size,
    消息: counts,
  }
  const { candidates, counts: files, bytes } = inspectResources(source, accounts)
  // 只用于空间不足故障演练，不等同于移动设备上的真实峰值。
  const budget = report.旧库字节 + bytes + accounts.length * 4 * 1024 * 1024
  if (!Number.isSafeInteger(source.freeBytes) || source.freeBytes < budget) throw Error("模拟空间不足或未知")
  return {
    accounts,
    candidates,
    report: { ...report, 附件: files, 候选附件字节: bytes, 模拟空间门槛字节: budget },
  }
}
