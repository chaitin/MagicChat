//! 会话快照的内存副本。消息和事件进度以 SQLite 事务中的水位为准。
use super::*;
mod cleanup;
mod commands;
mod merge;
mod query;
pub(crate) mod reads;
mod sync;
pub(crate) mod view;
use store::{blob, decode, sql};

#[derive(Default)]
pub(crate) struct Conversations {
    pub data: HashMap<String, Value>,
    pub ui_loaded: HashMap<String, HashSet<String>>,
    // Availability checks already scheduled for this observation lifecycle.
    // Subscription rereads must not invalidate their own completed snapshots.
    pub ui_opened: HashMap<String, HashSet<String>>,
    pub ui_windows: HashMap<String, HashSet<String>>,
    pub ui_epochs: HashMap<String, u64>,
    pub ui_refreshes: HashMap<(String, u64, Option<String>), HashSet<String>>,
    pub ui_window_messages: HashMap<(String, String), HashSet<String>>,
    pub ui_submitting: HashSet<String>,
    pub generation: u64,
    // 记录最近一次失权，而不是只检查当前是否在群内。重新入群也不能放行旧的暂存任务。
    revoked_at: HashMap<String, u64>,
}
impl Conversations {
    fn revoke(&mut self, cid: &str) {
        self.data.remove(cid);
        self.ui_loaded.remove(cid);
        self.ui_opened.remove(cid);
        self.ui_windows.remove(cid);
        self.ui_refreshes.retain(|(id, _, _), _| id != cid);
        self.ui_window_messages.retain(|(id, _), _| id != cid);
        *self.ui_epochs.entry(cid.to_owned()).or_default() += 1;
        self.revoked_at.insert(cid.to_owned(), self.generation + 1);
    }
    pub(crate) fn revoked_since(&self, cid: &str, generation: u64) -> bool {
        self.revoked_at.get(cid).is_some_and(|n| *n > generation)
    }
}
impl Client {
    pub(crate) fn check_send_access(&self, cid: &str, generation: u64) -> Result<()> {
        if !self.ready.get() {
            return Err("closed".into());
        }
        let local = self.conversations.borrow();
        if local.revoked_since(cid, generation)
            || (local.revoked_at.contains_key(cid) && !local.data.contains_key(cid))
        {
            return Err("conversation_unavailable".into());
        }
        if local
            .data
            .get(cid)
            .is_some_and(|row| row["can_send"] == false)
        {
            return Err("forbidden".into());
        }
        Ok(())
    }
    pub(crate) fn state(&self, cid: &str) -> Result {
        self.conversations
            .borrow()
            .data
            .get(cid)
            .cloned()
            .ok_or_else(|| "conversation_unavailable".into())
    }
    pub(crate) async fn restore(&self) -> Result<()> {
        // 撤权标记独立提交。上次在删除历史前退出时，必须先完成隔离再恢复会话。
        for pending in self
            .rows(
                "SELECT id FROM directory_entries WHERE scope='cleanup.groups'",
                json!([]),
            )
            .await?
        {
            self.purge_group_history(&id(&pending, "id")?).await?;
        }
        let values = self
            .rows("SELECT data,pending_read_seq FROM conversations", json!([]))
            .await?;
        // 旧版迟到回执可能留下越界行；按会话索引清除，同时触发附件、检索清理。
        let mut cleanup = vec![];
        let mut restored = HashMap::new();
        for v in values {
            let mut state = decode(&v)?;
            if v["pending_read_seq"].is_number() {
                state["pending_read_seq"] = v["pending_read_seq"].clone()
            }
            let cid = id(&state, "id")?;
            if let Some(floor) = state["history_visible_from_seq"]
                .as_i64()
                .filter(|n| *n > 1)
            {
                cleanup.push(sql(
                    "DELETE FROM messages WHERE conversation_id=? AND seq<?",
                    json!([blob(&cid), floor]),
                ));
                if cleanup.len() == 200 {
                    self.db(std::mem::take(&mut cleanup), true).await?;
                }
            }
            restored.insert(cid, state);
        }
        if !cleanup.is_empty() {
            self.db(cleanup, true).await?;
        }
        self.conversations.borrow_mut().data = restored;
        Ok(())
    }
}
pub(crate) fn set_preview(state: &mut Value, msg: &Value) {
    if state["lastMessage"]["id"] == msg["id"]
        && (state["lastMessage"]["revoked"] == true
            || msg["revoked_at"].is_null()
                && msg["body"]["type"] != "revoked"
                && state["lastMessage"]["content_version"]
                    .as_i64()
                    .unwrap_or(0)
                    > msg["content_version"].as_i64().unwrap_or(0))
    {
        return;
    }
    let sender = &msg["sender"];
    let name = sender["name"].as_str();
    let revoked = !msg["revoked_at"].is_null() || msg["body"]["type"] == "revoked";
    state.as_object_mut().unwrap().remove("summary");
    state["lastMessage"] = json!({
        "id":msg["id"], "seq":msg["seq"], "type":msg["body"]["type"],
        "sender":{"id":sender["id"],"type":sender["type"]},
        "senderId":sender["id"], "senderName":name,
        "createdAt":msg["created_at"], "revoked":revoked, "content_version":msg["content_version"]
    });
    if !revoked {
        state["lastMessage"]["body"] = messages::preview_body(&msg["body"]);
        if matches!(msg["body"]["type"].as_str(), Some("sticker" | "ui"))
            && msg["summary"].is_string()
        {
            state["lastMessage"]["summary"] = msg["summary"].clone();
        }
    }
}
pub(crate) fn state_sql(cid: &str, v: &Value) -> Value {
    let mut data = v.clone();
    let pending = data.as_object_mut().unwrap().remove("pending_read_seq");
    sql(
        "INSERT OR REPLACE INTO conversations(id,data,pending_read_seq) VALUES(?,?,?)",
        json!([blob(cid), data.to_string(), pending]),
    )
}
