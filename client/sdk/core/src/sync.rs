use super::*;
use std::collections::BTreeSet;
use store::{blob, sql};

impl Client {
    pub(crate) async fn sync_item(&self, stream: &str, q: Value, p: usize) -> Result {
        let cid = id(&q, "id")?;
        let generation = self.conversations.borrow().generation;
        let result = self.fetch_sync_item(stream, q, p).await;
        // 前台、定位、后台补拉和事件回查共享同一权限边界，不能只上报错误。
        if result
            .as_ref()
            .is_err_and(|code| code == "conversation_unavailable")
        {
            if self.conversations.borrow().revoked_since(&cid, generation) {
                return Err("stale_response".into());
            }
            self.apply_states(vec![], vec![cid]).await?;
        }
        result
    }

    async fn fetch_sync_item(&self, stream: &str, q: Value, p: usize) -> Result {
        let response = self
            .http(
                "POST",
                &format!("/v2/sync/{stream}"),
                json!({"conversations":[q]}),
                p,
            )
            .await?;
        let items = array(&response["conversations"])?;
        if items.len() != 1 || items[0]["id"] != q["id"] {
            return Err("bad_response".into());
        }
        let r = &items[0];
        if let Some(code) = r["error"]["code"].as_str() {
            return Err(code.into());
        }
        if r["deferred"] == true {
            return Err("deferred".into());
        }
        Ok(r.clone())
    }
    pub(crate) async fn synchronize(&self, ids: Vec<String>, p: usize) -> Result {
        let _sync = self.sync_lock.lock().await;
        let mut changed = self.states(&ids, p).await?;
        if ids.is_empty() {
            let absent = self
                .conversations
                .borrow()
                .data
                .keys()
                .filter(|cid| changed.binary_search(cid).is_err())
                .cloned()
                .collect::<Vec<_>>();
            for chunk in absent.chunks(100) {
                changed.extend(self.states(chunk, p).await?);
            }
            // 旧库和只定位过历史的会话可能有消息但没有连续水位。用现有索引判断是否需要追赶，
            // 不把一页历史的序号当作已同步进度，也不为只有摘要的会话下载正文。
            let tracked = self.rows(
                "SELECT c.id FROM conversations c
                 WHERE EXISTS (SELECT 1 FROM conversation_sync s WHERE s.id=c.id)
                    OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.seq IS NOT NULL)",
                json!([]),
            ).await?;
            let tracked = tracked
                .iter()
                .map(|row| id(row, "id"))
                .collect::<Result<HashSet<_>>>()?;
            changed.retain(|cid| tracked.contains(cid));
        }
        let mut failed = vec![];
        for cid in changed {
            let Ok(state) = self.state(&cid) else {
                continue;
            };
            let caught = async {
                self.catch_up(&cid, &state, p).await?;
                self.calibrate_loaded_ui(&cid, p).await
            }
            .await;
            if let Err(e) = caught {
                failed.push(json!({"id":cid,"code":e}));
            }
        }
        let report = json!({"failed":failed});
        // 事件还会发给不持有调用回执的观察者。局部补拉不能充当整轮校准的完成信号。
        let mut event = report.clone();
        event["scope"] = json!(if ids.is_empty() { "all" } else { "targeted" });
        self.emit("sync.completed", event);
        Ok(report)
    }
    async fn catch_up(&self, cid: &str, state: &Value, p: usize) -> Result<()> {
        let generation = self.conversations.borrow().generation;
        let head = seq(&state["last_message_seq"])?;
        let event_head = seq(&state["last_event_seq"])?;
        let row = self
            .rows(
                "SELECT base,msg,event FROM conversation_sync WHERE id=?",
                json!([blob(cid)]),
            )
            .await?;
        let base = row
            .first()
            .and_then(|r| r["base"].as_i64())
            .unwrap_or((head - 30).max(0))
            .max(seq(&state["history_visible_from_seq"])? - 1);
        let mut after = row
            .first()
            .and_then(|r| r["msg"].as_i64())
            .unwrap_or(0)
            .max(base);
        let mut events = row.first().and_then(|r| r["event"].as_i64()).unwrap_or(0);
        while after < head {
            let result = self
                .sync_item(
                    "messages",
                    json!({"id":cid,"after_seq":after,"through_seq":head,"limit":50}),
                    p,
                )
                .await?;
            let next = advance(&result["page"], after, head)?;
            let items = array(&result["messages"])?;
            for item in items {
                if !(after + 1..=next).contains(&seq(&item["seq"])?) {
                    return Err("bad_range".into());
                }
            }
            self.commit_page(
                cid,
                items,
                Some((after + 1, next)),
                vec![progress(cid, base, next, events)],
                generation,
            )
            .await?;
            after = next;
        }
        while events < event_head {
            let result = self
                .sync_item(
                    "events",
                    json!({"id":cid,"after_seq":events,"through_seq":event_head,"limit":100}),
                    p,
                )
                .await?;
            let next = advance(&result, events, event_head)?;
            let mut targets = BTreeSet::new();
            let mut last = events;
            for item in array(&result["events"])? {
                let pos = seq(&item["seq"])?;
                if pos <= last || pos > next {
                    return Err("bad_range".into());
                }
                last = pos;
                targets.insert(seq(&item["message_seq"])?);
            }
            let mut extra = vec![progress(cid, base, after, next)];
            let mut items = vec![];
            if !targets.is_empty() {
                let snapshot = self
                    .sync_item("messages", json!({"id":cid,"seqs":targets}), p)
                    .await?;
                items = array(&snapshot["messages"])?.clone();
                for item in &items {
                    if !targets.remove(&seq(&item["seq"])?) {
                        return Err("bad_range".into());
                    }
                }
                for pos in &targets {
                    extra.push(sql(
                        "DELETE FROM messages WHERE conversation_id=? AND seq=?",
                        json!([blob(cid), pos]),
                    ));
                }
            }
            self.commit_page(cid, &items, None, extra, generation)
                .await?;
            if !targets.is_empty() {
                self.invalidate_files();
                self.emit(
                    "messages.changed",
                    json!({"conversationId":cid,"removedSeqs":targets}),
                );
            }
            events = next;
        }
        Ok(())
    }
}
fn advance(page: &Value, after: i64, head: i64) -> Result<i64> {
    let next = seq(&page["next_seq"])?;
    if seq(&page["through_seq"])? != head || next <= after || next > head {
        return Err("invalid_cursor".into());
    }
    Ok(next)
}
fn progress(cid: &str, base: i64, msg: i64, event: i64) -> Value {
    sql(
        "INSERT INTO conversation_sync VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
         msg=MAX(msg,excluded.msg),event=MAX(event,excluded.event)",
        json!([blob(cid), base, msg, event]),
    )
}
#[test]
fn checks_progress() {
    for n in [0, 10, 25] {
        assert!(advance(&json!({"next_seq":n,"through_seq":20}), 10, 20).is_err());
    }
    assert_eq!(
        advance(&json!({"next_seq":20,"through_seq":20}), 10, 20),
        Ok(20)
    );
}
