import type { AccountDataBridge, DesktopContactDirectory } from "../../../shared/account-data.ts"
import type { OfficeBridge } from "../../../shared/sdk-office.ts"

export type DirectorySnapshot = {
  // undefined：首次本地读取尚未返回；null：没有可用缓存。空名单也是有效快照。
  directory?: DesktopContactDirectory | null
  pending: boolean
  error?: string
}

// 断网或暂时读取失败可以继续展示旧名单；权限或会话失效时不可沿用旧数据。
const invalidatesDirectory = new Set([
  "directory_not_ready",
  "account_changed",
  "account_mismatch",
  "account_not_found",
  "unauthorized",
  "forbidden",
  "invalid_session",
  "expired_session",
  "closed",
])

// 一个工作区只持有当前账号的名单。页面卸载时释放选择、搜索和在线状态，不丢掉名单。
export function observeContactDirectory(
  targetId: string,
  data: Pick<AccountDataBridge, "getContacts" | "refreshContacts" | "onChanged">,
  office: Pick<OfficeBridge, "onChanged"> | undefined,
  publish: (snapshot: DirectorySnapshot) => void,
) {
  let directory: DirectorySnapshot["directory"]
  let closed = false
  let reading: "local" | "refresh" | undefined
  let dirty = false
  let refreshRequested = false

  async function read() {
    if (closed || reading) return
    do {
      reading = refreshRequested ? "refresh" : "local"
      refreshRequested = false
      dirty = false
      const result = await (
        reading === "refresh" ? data.refreshContacts(targetId) : data.getContacts(targetId)
      ).catch(() => ({
        ok: false as const,
        error: { code: "internal", message: "无法读取通讯录" },
      }))
      if (closed) return
      // 读取期间收到变更，重读最新本地名单，不能把变更通知变成另一轮联网刷新。
      if (dirty) continue
      if (result.ok) directory = result.data
      else if (!directory || invalidatesDirectory.has(result.error.code)) directory = null
      publish({
        directory,
        pending: refreshRequested,
        error: !result.ok && !refreshRequested ? result.error.message : undefined,
      })
    } while (dirty || refreshRequested)
    reading = undefined
  }

  function changed() {
    dirty = true
    void read()
  }
  const stopData = data.onChanged((event) => {
    if (event.targetId === targetId && event.domains.includes("contacts")) changed()
  })
  const stopOffice = office?.onChanged((event) => {
    if (event.targetId === targetId) changed()
  })
  // 先预读 SDK 本地快照，即使此时已经点开通讯录，也先交付本地结果。
  void read()
  return {
    refresh() {
      if (closed || refreshRequested || reading === "refresh") return
      refreshRequested = true
      publish({ directory, pending: true })
      void read()
    },
    close() {
      closed = true
      stopOffice?.()
      stopData()
    },
  }
}
