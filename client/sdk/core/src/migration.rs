//! 独立校准实例只写 SDK 的本地副本。重开普通实例前必须由调用方完成账号交接。
use super::*;

pub(super) fn command(op: &str) -> bool {
    matches!(
        op,
        "sync"
            | "conversations.get"
            | "messages.list"
            | "messages.get"
            | "storage.usage"
            | "migration.cache"
    )
}

// 即使将来读命令新增了后台工作，未明确允许的请求也不能离开内核。
pub(super) fn effect(op: &str, args: &Value) -> bool {
    match op {
        "db" | "init" | "delay" => true,
        "files" => {
            args["staged"] != true
                && matches!(
                    args["action"].as_str(),
                    Some("stat" | "remove" | "download" | "commit" | "discard")
                )
        }
        "http" if args.get("upload").is_none() => {
            let path = args["path"]
                .as_str()
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("");
            matches!(
                (args["method"].as_str(), path),
                (Some("GET"), "/me" | "/v2/sync/state")
                    | (
                        Some("POST"),
                        "/v2/sync/messages"
                            | "/v2/sync/events"
                            | "/v2/resolve/users"
                            | "/v2/resolve/groups"
                            | "/v2/resolve/apps"
                            | "/temporary-files/read-urls"
                    )
            )
        }
        _ => false,
    }
}

impl Client {
    pub(crate) async fn cache_for_migration(&self, args: &Value) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        let cid = id(args, "conversationId")?;
        let fid = id(args, "fileId")?;
        let mid = id(args, "messageId")?;
        let local = self.message_by_id(&json!({"id":mid})).await?;
        let matches = |msg: &Value| {
            msg["conversation_id"] == cid
                && msg["id"] == mid
                && msg["revoked_at"].is_null()
                && msg["body"]["file_id"] == fid
                && self.message_visible(msg)
        };
        if local["sendStatus"] != "sent" || !matches(&local) {
            return Err("attachment_unavailable".into());
        }
        // 缓存命中不代表仍有权限。先通过按序号回查确认原始消息和直接引用，再走正常下载流程。
        let current = self
            .sync_item(
                "messages",
                json!({"id":cid,"seqs":[local["seq"]]}),
                self.priority,
            )
            .await?;
        if !array(&current["messages"])?
            .iter()
            .any(|m| matches(m) && m["seq"] == local["seq"])
        {
            return Err("attachment_unavailable".into());
        }
        let file = self
            .attachments("attachments.get", &json!({"fileId":fid}))
            .await?;
        Ok(json!({"sizeBytes":file["sizeBytes"]}))
    }

    pub(crate) async fn check_migration_target(&self) -> Result<()> {
        // 已有本地工作时不允许校准覆盖它。不能用仅列最近 500 条的 pending 接口判断。
        let row = self
            .rows(
                "SELECT EXISTS(SELECT 1 FROM drafts)
            OR EXISTS(SELECT 1 FROM messages WHERE seq IS NULL OR status<>0)
            OR EXISTS(SELECT 1 FROM conversations WHERE pending_read_seq IS NOT NULL) AS busy",
                json!([]),
            )
            .await?;
        if row[0]["busy"] != 0 {
            return Err("migration_local_work".into());
        }
        Ok(())
    }
}
