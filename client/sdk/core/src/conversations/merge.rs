use super::*;
use cleanup::{history_deletes, purge};

// 同一批状态、话题关系和撤权清理必须在一笔事务中落盘。
struct Changes {
    writes: Vec<Value>,
    changed: Vec<(String, Value)>,
    refresh: Vec<(String, String, i64)>,
}

impl Client {
    pub(crate) async fn apply_states(
        &self,
        rows: Vec<Value>,
        mut denied: Vec<String>,
    ) -> Result<()> {
        let generation = self.conversations.borrow().generation;
        let _guard = self.writer().await;
        if !rows.is_empty() && self.conversations.borrow().generation != generation {
            return Err("stale_response".into());
        }
        let Changes {
            writes,
            changed,
            refresh,
        } = self.plan_states(rows, &mut denied)?;
        if !writes.is_empty() {
            if let Err(code) = self.db(writes, true).await {
                self.isolate_denied(&denied).await?;
                return Err(code);
            }
            self.publish_states(generation, &denied, &changed)?;
        }
        for (kind, uid, version) in refresh {
            self.observe_version(&kind, uid, version);
        }
        Ok(())
    }

    fn plan_states(&self, rows: Vec<Value>, denied: &mut Vec<String>) -> Result<Changes> {
        let mut writes = vec![];
        let mut changed = vec![];
        let mut refresh = vec![];
        let local = self.conversations.borrow();
        for (cid, row) in &local.data {
            if let Some(parent) = row["parent_conversation_id"].as_str() {
                if denied.iter().any(|x| x == parent)
                    || rows.iter().any(|v| {
                        v["id"] == parent
                            && v["history_visible_from_seq"].as_i64()
                                > row["source_message_seq"].as_i64()
                    })
                {
                    denied.push(cid.clone());
                }
            }
        }
        for cid in denied.iter() {
            writes.extend(purge(cid));
        }
        for mut v in rows {
            let cid = id(&v, "id")?;
            if denied.contains(&cid)
                || v["parent_conversation_id"]
                    .as_str()
                    .is_some_and(|parent| denied.iter().any(|id| id == parent))
            {
                continue;
            }
            let from = seq(&v["history_visible_from_seq"])?;
            if let Some(old) = local.data.get(&cid) {
                merge_existing(&mut v, old, &cid, from, &mut writes);
            }
            if let (Some(kind), Some(uid)) =
                (v["entity"]["type"].as_str(), v["entity"]["id"].as_str())
            {
                let version = seq(&v["version"])?;
                refresh.push((kind.to_owned(), uuid(uid)?, version));
            }
            if local.data.get(&cid) == Some(&v) {
                continue;
            }
            if let Some(version) = v["my_choice_version"].as_i64() {
                if local
                    .data
                    .get(&cid)
                    .and_then(|row| row["my_choice_version"].as_i64())
                    .is_none_or(|old| version > old)
                {
                    writes.push(sql(
                        "UPDATE messages SET data=json_set(data,'$.required_my_choice_version',CAST(? AS INTEGER)) WHERE conversation_id=? AND revoked=0 AND json_extract(data,'$.body.type')='ui' AND COALESCE(json_extract(data,'$.verified_my_choice_version'),-1) < ?",
                        json!([version,blob(&cid),version]),
                    ));
                }
            }
            writes.push(state_sql(&cid, &v));
            if v["type"] == "topic" {
                writes.push(sql(
                    "INSERT OR REPLACE INTO topics VALUES (?,?,?,?)",
                    json!([
                        blob(&cid),
                        blob(&id(&v, "parent_conversation_id")?),
                        blob(&id(&v, "source_message_id")?),
                        v["source_message_seq"]
                    ]),
                ));
            }
            changed.push((cid, v));
        }
        Ok(Changes {
            writes,
            changed,
            refresh,
        })
    }

    async fn isolate_denied(&self, denied: &[String]) -> Result<()> {
        // 名单清理失败不能使已撤权的会话和消息跟随整笔事务回滚后重新可见。
        if !denied.is_empty() {
            self.invalidate_history(denied);
            let fallback = denied.iter().flat_map(|cid| history_deletes(cid)).collect();
            if self.db(fallback, true).await.is_err() {
                // 隔离失败时停止当前实例提供本地查询，交给宿主修复存储。
                self.ready.set(false);
                self.set_online(false);
                self.emit(
                    "sync.failed",
                    json!({"code":"storage","marked":false,"scope":"history"}),
                );
            }
        }
        for cid in denied {
            self.failed_purge("groups", contacts::Id::parse(cid)?).await;
        }
        Ok(())
    }

    fn publish_states(
        &self,
        generation: u64,
        denied: &[String],
        changed: &[(String, Value)],
    ) -> Result<()> {
        let mut local = self.conversations.borrow_mut();
        // DB 操作在途时也可能收到明确撤权。清理任务已排队，不得重新发布旧快照。
        let stale = local.generation != generation;
        for cid in denied {
            self.stop_typing(Some(cid));
            self.clear_status(cid, None);
            local.revoke(cid);
            let uid = contacts::Id::parse(cid)?;
            self.profiles
                .borrow_mut()
                .invalidate_scope(self, "groups", &uid);
            self.members_revoked(&uid);
        }
        if !denied.is_empty()
            || changed.iter().any(|(cid, v)| {
                local.data.get(cid).is_some_and(|old| {
                    old["history_visible_from_seq"] != v["history_visible_from_seq"]
                })
            })
        {
            local.generation += 1;
            self.invalidate_files();
        }
        if stale && !changed.is_empty() {
            return Err("stale_response".into());
        }
        for (cid, row) in changed {
            local.data.insert(cid.clone(), row.clone());
            if let Some(ids) = local.ui_loaded.get(cid) {
                self.emit("messages.changed", json!({"conversationId":cid,"ids":ids}));
            }
        }
        self.emit(
            "conversations.changed",
            json!({"ids":changed.iter().map(|(c,_)|c).collect::<Vec<_>>(),"removed":denied}),
        );
        Ok(())
    }
}

fn merge_existing(v: &mut Value, old: &Value, cid: &str, from: i64, writes: &mut Vec<Value>) {
    reads::merge(v, old);
    if let (Some(next), Some(previous)) = (
        v["my_choice_version"].as_i64(),
        old["my_choice_version"].as_i64(),
    ) {
        if previous > next {
            v["my_choice_version"] = json!(previous);
        }
    }
    // 较早发出的状态查询不可覆盖已到达的更新消息。
    if old["last_message_seq"].as_i64() > v["last_message_seq"].as_i64() {
        v["last_message_seq"] = old["last_message_seq"].clone();
        v["last_message_at"] = old["last_message_at"].clone();
        v.as_object_mut().unwrap().remove("lastMessage");
        v.as_object_mut().unwrap().remove("summary");
    }
    if old["last_message_seq"] == v["last_message_seq"]
        && (v.get("lastMessage").is_none()
            || old["lastMessage"]["id"] == v["lastMessage"]["id"]
                && (old["lastMessage"]["revoked"] == true
                    || v["lastMessage"]["revoked"] != true
                        && old["lastMessage"]["content_version"].as_i64().unwrap_or(0)
                            > v["lastMessage"]["content_version"].as_i64().unwrap_or(0)))
    {
        if let Some(value) = old.get("lastMessage") {
            v["lastMessage"] = value.clone();
        }
    }
    if old["history_visible_from_seq"].as_i64().unwrap_or(1) < from {
        writes.push(sql(
            "DELETE FROM messages WHERE conversation_id=? AND seq<?",
            json!([blob(cid), from]),
        ));
        writes.push(sql(
            "DELETE FROM message_ranges WHERE id=? AND start_seq<?",
            json!([blob(cid), from]),
        ));
        if v["lastMessage"]["seq"].as_i64() < Some(from) {
            v.as_object_mut().unwrap().remove("summary");
            v.as_object_mut().unwrap().remove("lastMessage");
        }
    }
}
