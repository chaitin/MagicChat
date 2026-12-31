use super::*;
use std::collections::BTreeSet;
impl Client {
    pub(crate) async fn states(&self, ids: &[String], p: usize) -> Result<Vec<String>> {
        if ids.len() > 100 {
            return Err("invalid_batch".into());
        }
        let mut cursor = String::new();
        let mut seen = BTreeSet::new();
        let include_last = !ids.is_empty() || self.conversations.borrow().data.is_empty();
        let mut missing = vec![];
        loop {
            let limit = if include_last { 50 } else { 500 };
            let mut query = if !ids.is_empty() {
                format!("ids={}", ids.join(","))
            } else if cursor.is_empty() {
                format!("limit={limit}")
            } else {
                format!("limit={limit}&cursor={cursor}")
            };
            if include_last {
                query.push_str("&include_last_message=true");
            }
            let generation = self.conversations.borrow().generation;
            let data = self
                .http("GET", &format!("/v2/sync/state?{query}"), Value::Null, p)
                .await?;
            if self.conversations.borrow().generation != generation {
                return Err("stale_response".into());
            }
            let mut rows = Vec::new();
            let mut denied = vec![];
            let mut deferred = vec![];
            let mut failed = false;
            for row in array(&data["conversations"])? {
                let cid = id(row, "id")?;
                if !ids.is_empty() && !ids.contains(&cid) || !seen.insert(cid.clone()) {
                    return Err("bad_response".into());
                }
                if row["error"]["code"] == "conversation_unavailable" {
                    denied.push(cid);
                    continue;
                }
                if row["deferred"] == true || !row["error"].is_null() {
                    // 服务端按字节预算延期，明确撤权项可能排在延期项之后。
                    if row["deferred"] == true {
                        deferred.push(cid);
                    } else {
                        failed = true;
                    }
                    continue;
                }
                seq(&row["last_message_seq"])?;
                seq(&row["last_event_seq"])?;
                if let Some(v) = row.get("my_choice_version") {
                    seq(v)?;
                }
                if row["type"] == "topic" {
                    id(row, "parent_conversation_id")?;
                    id(row, "source_message_id")?;
                    seq(&row["source_message_seq"])?;
                }
                let mut v = row.clone();
                if let Some(last) = v.as_object_mut().unwrap().remove("last_message") {
                    if last.is_null() {
                        v["lastMessage"] = Value::Null;
                    } else {
                        if id(&last, "conversation_id")? != cid
                            || seq(&last["seq"])? > seq(&v["last_message_seq"])?
                            || seq(&last["seq"])? < seq(&v["history_visible_from_seq"])?
                        {
                            return Err("bad_response".into());
                        }
                        set_preview(&mut v, &last);
                    }
                } else if !include_last
                    && v["last_message_seq"].as_i64() > Some(0)
                    && self
                        .conversations
                        .borrow()
                        .data
                        .get(&cid)
                        .is_none_or(|old| {
                            old["last_message_seq"] != v["last_message_seq"]
                                || old["last_event_seq"] != v["last_event_seq"]
                                || old.get("lastMessage").is_none()
                        })
                {
                    missing.push(cid);
                }
                rows.push(v);
            }
            self.apply_states(rows, denied).await?;
            if failed || (!deferred.is_empty() && ids.len() <= 1) {
                return Err("deferred".into());
            }
            // 只重查延期项；即使整个批次延期，每轮也严格缩小。
            for chunk in deferred.chunks((ids.len() / 2).max(1)) {
                Box::pin(self.states(chunk, p)).await?;
            }
            if !ids.is_empty() || data["has_more"] != true {
                break;
            }
            let next = text(&data, "next_cursor")?;
            if next == cursor
                || !next
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            {
                return Err("bad_cursor".into());
            }
            cursor = next;
        }
        if !ids.is_empty() && seen.len() != ids.len() {
            return Err("bad_response".into());
        }
        // 补摘要只更新会话状态，不调用消息窗口提交或推进同步游标。
        for chunk in missing.chunks(100) {
            Box::pin(self.states(chunk, p)).await?;
        }
        Ok(seen.into_iter().collect())
    }
}
