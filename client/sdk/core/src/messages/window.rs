use super::*;

impl Client {
    async fn local_after(&self, cid: &str, after: i64, limit: i64) -> Result {
        let rows = self
            .db(
                vec![
            sql(&format!("SELECT {FIELDS} FROM messages WHERE conversation_id=? AND seq>?
                          ORDER BY seq LIMIT ?"),json!([blob(cid),after,limit+1])),
            sql("SELECT end_seq FROM message_ranges WHERE id=? AND start_seq<=? AND end_seq>?
                 ORDER BY end_seq DESC LIMIT 1",json!([blob(cid),after+1,after])),
            sql("SELECT 1 AS present FROM messages WHERE conversation_id=? AND seq<=? LIMIT 1",
                json!([blob(cid),after])),
        ],
                false,
            )
            .await?;
        let state = self.state(cid)?;
        let head = seq(&state["last_message_seq"])?;
        let items = array(&rows[0])?;
        let page = items
            .iter()
            .take(limit as usize)
            .map(record)
            .collect::<Result<Vec<_>>>()?;
        let end = rows[1][0]["end_seq"].as_i64().unwrap_or(after);
        let last = page.last().and_then(|m| m["seq"].as_i64()).unwrap_or(after);
        let gap = end < last || (page.len() < limit as usize && end < head);
        Ok(json!({
            "messages":page, "hasMoreAfter":items.len()>limit as usize || end<head,
            "hasMoreBefore":!rows[2][0].is_null() || after>=seq(&state["history_visible_from_seq"])?,
            "sourceMessage":null, "gap":gap
        }))
    }
    pub(super) async fn after_page(
        &self,
        cid: &str,
        after: i64,
        limit: i64,
        refresh: bool,
        local_only: bool,
        p: usize,
    ) -> Result {
        if self.state(cid).is_err() && self.online.get() && !local_only {
            let _sync = self.sync_lock.lock().await;
            self.states(&[cid.to_owned()], p).await?;
        }
        let state = self.state(cid)?;
        let after = after.max(seq(&state["history_visible_from_seq"])? - 1);
        let local = self.local_after(cid, after, limit).await?;
        if local_only || (!refresh && local["gap"] == false) {
            return Ok(local);
        }
        if !self.online.get() {
            return if array(&local["messages"])?.is_empty() {
                Err("offline".into())
            } else {
                Ok(local)
            };
        }
        let generation = self.conversations.borrow().generation;
        let result = self
            .sync_item(
                "messages",
                json!({"id":cid,"after_seq":after,"limit":limit}),
                p,
            )
            .await?;
        let next = seq(&result["page"]["next_seq"])?;
        let through = seq(&result["page"]["through_seq"])?;
        let items = array(&result["messages"])?;
        if next < after
            || next > through
            || (next == after && through > after)
            || items.len() > limit as usize
            || items
                .iter()
                .any(|m| m["seq"].as_i64().is_none_or(|n| n <= after || n > next))
        {
            return Err("bad_response".into());
        }
        self.commit_page(cid, items, Some((after + 1, next)), vec![], generation)
            .await?;
        let mut page = self.local_after(cid, after, limit).await?;
        if next < through {
            page["hasMoreAfter"] = json!(true)
        }
        Ok(page)
    }
    pub(crate) async fn locate(&self, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let before = seq(a.get("before").unwrap_or(&json!(20)))?;
        let after = seq(a.get("after").unwrap_or(&json!(20)))?;
        if before > 99 || after > 100 || a.get("seq").is_some() == a.get("messageId").is_some() {
            return Err("invalid_range".into());
        }
        let mid = a.get("messageId").map(|_| id(a, "messageId")).transpose()?;
        let pos = if let Some(mid) = &mid {
            let local = self
                .rows(
                    "SELECT seq FROM messages WHERE conversation_id=? AND id=?",
                    json!([blob(&cid), blob(mid)]),
                )
                .await?;
            if let Some(n) = local.first().and_then(|r| r["seq"].as_i64()) {
                n
            } else {
                let reply = self
                    .http(
                        "POST",
                        "/v2/sync/locate",
                        json!({"conversation_id":cid,"message_id":mid}),
                        p,
                    )
                    .await?;
                if reply["message_id"] != *mid || reply["conversation_id"] != cid {
                    return Err("bad_response".into());
                }
                seq(&reply["seq"])?
            }
        } else {
            seq(&a["seq"])?
        };
        if pos == 0 || pos >= MAX_SEQ - 1 {
            return Err("invalid_range".into());
        }
        if self.online.get()
            && self
                .state(&cid)
                .map_or(true, |v| v["last_message_seq"].as_i64() < Some(pos))
        {
            let _lock = self.sync_lock.lock().await;
            self.states(std::slice::from_ref(&cid), p).await?;
        }
        let current = self.state(&cid)?;
        if pos < seq(&current["history_visible_from_seq"])?
            || pos > seq(&current["last_message_seq"])?
        {
            return Err("message_unavailable".into());
        }
        let generation = self.conversations.borrow().generation;
        let mut left = self.load_page(&cid, pos + 1, before + 1).await?;
        if left["gap"] == true && self.online.get() {
            self.fetch_history(&cid, pos + 1, before + 1, p).await?;
        }
        let right = if after > 0 {
            // 定位时只有锚点是必需的。离线右侧可以是带缺口的空窗口，不能抹掉左侧结果。
            self.after_page(&cid, pos, after, false, !self.online.get(), p)
                .await?
        } else {
            json!({"messages":[],"hasMoreAfter":pos<seq(&current["last_message_seq"])?,"gap":false})
        };
        // 右侧补查期间可能发生撤回或失权；按最终可见范围重新读取锚点。
        left = self.load_page(&cid, pos + 1, before + 1).await?;
        if generation != self.conversations.borrow().generation {
            return Err("stale_response".into());
        }
        let pivot = array(&left["messages"])?
            .last()
            .ok_or(if self.online.get() {
                "message_unavailable"
            } else {
                "offline"
            })?;
        if pivot["seq"] != pos || mid.is_some_and(|m| pivot["id"] != m) {
            return Err(if self.online.get() {
                "message_unavailable"
            } else {
                "offline"
            }
            .into());
        }
        let index = array(&left["messages"])?.len() - 1;
        left["messages"]
            .as_array_mut()
            .unwrap()
            .extend(array(&right["messages"])?.iter().cloned());
        left["targetIndex"] = json!(index);
        left["hasMoreAfter"] = right["hasMoreAfter"].clone();
        left["gap"] = json!(left["gap"] == true || right["gap"] == true);
        Ok(left)
    }
}
