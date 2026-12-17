//! 访问范围缩小时先阻断旧读者，再清理受影响的会话及历史。
use super::*;
impl Client {
    // 目录/实体校准也能确认失权。将已缓存的会话树与新快照放在同一事务中删除。
    pub(crate) fn append_revoked_history(
        &self,
        groups: impl Iterator<Item = contacts::Id>,
        writes: &mut Vec<Value>,
    ) -> Vec<String> {
        let lost = groups.map(|id| id.to_string()).collect::<HashSet<_>>();
        if lost.is_empty() {
            return vec![];
        }
        let store = self.conversations.borrow();
        let ids = store
            .data
            .iter()
            .filter(|(cid, v)| {
                lost.contains(*cid)
                    || v["parent_conversation_id"]
                        .as_str()
                        .is_some_and(|p| lost.contains(p))
            })
            .map(|(cid, _)| cid.clone())
            .collect::<Vec<_>>();
        writes.extend(ids.iter().flat_map(|cid| history_deletes(cid)));
        ids
    }

    pub(crate) fn block_group_history(&self, gid: &str) {
        let mut ids = vec![gid.to_owned()];
        ids.extend(
            self.conversations
                .borrow()
                .data
                .iter()
                .filter(|(_, row)| row["parent_conversation_id"] == gid)
                .map(|(id, _)| id.clone()),
        );
        self.invalidate_history(&ids);
    }

    // 与成员名单物理清理分开提交，名单删除失败不能回滚历史隔离。
    pub(crate) async fn purge_group_history(&self, gid: &str) -> Result<()> {
        let mut writes = history_deletes(gid);
        for row in self
            .rows(
                "SELECT id FROM topics WHERE parent_id=?",
                json!([blob(gid)]),
            )
            .await?
        {
            writes.extend(history_deletes(&id(&row, "id")?));
        }
        self.db(writes, true).await?;
        self.invalidate_files();
        Ok(())
    }

    pub(crate) fn message_visible(&self, msg: &Value) -> bool {
        let Some(cid) = msg["conversation_id"].as_str() else {
            return false;
        };
        self.conversations.borrow().data.get(cid).is_some_and(|v| {
            msg["seq"]
                .as_i64()
                .is_some_and(|n| n >= v["history_visible_from_seq"].as_i64().unwrap_or(1))
        })
    }

    pub(crate) fn invalidate_history(&self, ids: &[String]) {
        if ids.is_empty() {
            return;
        }
        let mut local = self.conversations.borrow_mut();
        for cid in ids {
            self.stop_typing(Some(cid));
            self.clear_status(cid, None);
            local.revoke(cid);
        }
        local.generation += 1;
        drop(local);
        self.window.take();
        self.invalidate_files();
        self.emit("conversations.changed", json!({"ids":[],"removed":ids}));
    }
}
pub(super) fn purge(cid: &str) -> Vec<Value> {
    let mut statements = history_deletes(cid);
    statements.push(sql(
        "DELETE FROM directory_entries WHERE scope='joined_group_ids' AND id=?",
        json!([blob(cid)]),
    ));
    statements.push(sql("DELETE FROM groups WHERE id=?", json!([blob(cid)])));
    statements.push(sql(
        "DELETE FROM group_members WHERE group_id=?",
        json!([blob(cid)]),
    ));
    statements
}
pub(super) fn history_deletes(cid: &str) -> Vec<Value> {
    let mut statements = vec![];
    for table in [
        "conversations",
        "topics",
        "conversation_sync",
        "message_ranges",
    ] {
        statements.push(sql(
            &format!("DELETE FROM {table} WHERE id=?"),
            json!([blob(cid)]),
        ));
    }
    statements.push(sql(
        "DELETE FROM messages WHERE conversation_id=? AND seq IS NOT NULL",
        json!([blob(cid)]),
    ));
    statements.push(sql(
        "UPDATE messages SET status=3,error='conversation_unavailable'
         WHERE conversation_id=? AND seq IS NULL",
        json!([blob(cid)]),
    ));
    statements
}
