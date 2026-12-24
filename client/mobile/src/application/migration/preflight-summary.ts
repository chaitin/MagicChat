const blocked = "无法安全读取旧数据，检查已停止。未启动迁移。"

// 只把白名单数值投影给页面，不展示宿主返回的异常、路径或任意文本。
export function preflightSummary(raw: string) {
  try {
    const result = JSON.parse(raw)
    if (result.status === "blocked") {
      switch (result.code) {
        case "journal_present":
          return "发现未合并的数据库日志。为避免漏计，本次不读取，也不会强制合并。"
        case "unsupported_version":
          return "旧数据库版本未支持，未升级或改写旧库。"
        case "changed":
          return "检查期间数据发生变化，本次结果已作废。"
        case "missing_index":
        case "missing_or_invalid":
          return "未找到完整的旧账号索引或数据库，未创建新文件。"
        case "invalid_index":
          return "账号、服务器或缓存索引不匹配，无法可靠统计。"
        default:
          return blocked
      }
    }
    if (result.status !== "inspected") return blocked
    const {
      accounts,
      reauth,
      pendingCleanup,
      resourceIndexPresent,
      fromYear,
      messages: m,
      attachments: f,
    } = result.summary
    const nums = [
      accounts,
      reauth,
      pendingCleanup,
      fromYear,
      m.candidates,
      m.outside,
      m.invalid,
      m.removed,
      m.revoked,
      m.unmatched,
      f.candidates,
      f.shared,
      f.missing,
      f.invalid,
      f.unreferenced,
    ]
    if (
      typeof resourceIndexPresent !== "boolean" ||
      nums.some((n) => !Number.isSafeInteger(n) || n < 0) ||
      reauth > accounts
    )
      return blocked
    return [
      "已识别账号 " +
        accounts +
        " 个，其中原标记需重新登录 " +
        reauth +
        " 个；待清理记录 " +
        pendingCleanup +
        " 项。",
      "消息：待在线核验 " +
        m.candidates +
        " 条，在线窗口外 " +
        m.outside +
        " 条（从 " +
        fromYear +
        " 年起计算）。",
      "会话已移除或缺失 " +
        m.removed +
        " 条，已撤回 " +
        m.revoked +
        " 条，无法匹配账号 " +
        m.unmatched +
        " 条，异常 " +
        m.invalid +
        " 条。",
      resourceIndexPresent
        ? "附件：待核验 " +
          f.candidates +
          " 项，跨账号共享 " +
          f.shared +
          " 项，缺失 " +
          f.missing +
          " 项，异常 " +
          f.invalid +
          " 项，无有效引用 " +
          f.unreferenced +
          " 项。"
        : "缺少附件索引，附件数量未知。",
      "以上为本机缓存统计，不代表能够恢复的数量。",
    ].join("\n\n")
  } catch {
    return blocked
  }
}
