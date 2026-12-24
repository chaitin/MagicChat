package cloud.baizhi.sdk;

import org.json.JSONException;
import org.json.JSONObject;

final class Report {
    static final String BLOCKED = "未能安全读取数据，检查已停止。请保留现有应用和数据。";

    private static long count(JSONObject object, String key) throws JSONException {
        Object value = object.get(key);
        if (!(value instanceof Integer || value instanceof Long) || ((Number) value).longValue() < 0)
            throw new JSONException("invalid_count");
        return ((Number) value).longValue();
    }

    // 只允许计数和本地固定文案进入界面，错误码也不得直接展示。
    static String format(String raw) {
        try {
            JSONObject result = new JSONObject(raw);
            if ("blocked".equals(result.get("status"))) {
                switch (result.getString("code")) {
                    case "journal_present": return "发现未合并的数据库日志，未读取不完整的快照。请勿删除日志。";
                    case "unsupported_version": return "数据库版本不受支持。未执行升级或重建。";
                    case "changed": return "检查期间数据发生变化，已丢弃本次结果。";
                    case "missing_index": case "missing_or_invalid": return "未找到完整的旧版数据。未创建数据库，请勿清除数据。";
                    case "invalid_index": return "账号、服务器或附件索引不匹配，无法可靠统计。";
                    default: return BLOCKED;
                }
            }
            if (!"inspected".equals(result.get("status"))) return BLOCKED;
            JSONObject s = result.getJSONObject("summary"), m = s.getJSONObject("messages"), f = s.getJSONObject("attachments");
            long users = count(s,"accounts"), expired = count(s,"reauth");
            if (expired > users || !(s.get("resourceIndexPresent") instanceof Boolean)) return BLOCKED;
            String files = s.getBoolean("resourceIndexPresent")
                ? "候选 " + count(f,"candidates") + "　共享 " + count(f,"shared") + "　缺失 " + count(f,"missing")
                  + "\n异常 " + count(f,"invalid") + "　无有效引用 " + count(f,"unreferenced")
                : "缺少索引，附件数量未知";
            return "账号  ·  " + users + " 个\n标记需重登 " + expired + "　待清理记录 " + count(s,"pendingCleanup")
                + "\n\n消息  ·  自 " + count(s,"fromYear") + " 年起计算在线窗口\n待核验 " + count(m,"candidates") + "　窗口外 " + count(m,"outside")
                + "\n已撤回 " + count(m,"revoked") + "　异常 " + count(m,"invalid")
                + "\n会话已移除或缺失 " + count(m,"removed") + "　未匹配账号 " + count(m,"unmatched")
                + "\n\n附件\n" + files + "\n\n以上仅为本机缓存统计，不代表可恢复的数量。";
        } catch (Exception invalid) {
            return BLOCKED;
        }
    }
}
