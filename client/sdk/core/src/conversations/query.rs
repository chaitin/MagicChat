use super::*;
use view::{instant, read_view};
impl Client {
    pub(crate) async fn query_conversations(&self, op: &str, a: &Value, p: usize) -> Result {
        if op == "conversations.get" {
            let cid = id(a, "id")?;
            if self.online.get() && (a["refresh"] == true || self.state(&cid).is_err()) {
                let _sync = self.sync_lock.lock().await;
                self.states(&[cid], p).await?;
            }
        } else if self.online.get()
            && (self.conversations.borrow().data.is_empty() || a["refresh"] == true)
        {
            let _sync = self.sync_lock.lock().await;
            self.states(&[], p).await?;
        }
        self.conversation_view(a).await
    }
    async fn conversation_view(&self, a: &Value) -> Result {
        let mut ids = self.visible_ids(a)?;
        // 只有实际等待过资料查询，期间才可能发生撤权或置顶变化。
        if self.hydrate_cards(&ids, a.get("targets")).await {
            ids = self.visible_ids(a)?;
        }
        let store = self.conversations.borrow();
        let profiles = self.profiles.borrow();
        let mut cards = ids.into_iter().map(|cid| {
            let v = &store.data[&cid];
            let mut out = read_view(v, &profiles);
            out["createdAt"] = json!(instant(&v["created_at"]));
            out["isBuiltinAssistant"] = json!(v["is_builtin_assistant"] == true);
            out["parentId"] = v["parent_conversation_id"].clone();
            out["canSend"] = v["can_send"].clone();
            out["canModerateMessages"] = v["can_moderate_messages"].clone();
            let owner = v["parent_conversation_id"]
                .as_str()
                .and_then(|id| store.data.get(id))
                .unwrap_or(v);
            profiles.decorate(&mut out, &owner["entity"]);
            if !out["name"].is_string() {
                out["name"] = json!(v["topic_name"].as_str().unwrap_or_default());
            }
            if out["lastMessage"].is_object() {
                out["lastMessage"]["createdAt"] = json!(instant(&out["lastMessage"]["createdAt"]));
            }
            out
        });
        if a["id"].is_string() {
            return Ok(cards.next().unwrap_or(Value::Null));
        }
        Ok(Value::Array(cards.collect()))
    }
}
