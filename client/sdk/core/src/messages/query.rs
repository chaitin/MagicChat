use super::*;
impl Client {
    pub(crate) async fn message_by_id(&self, a: &Value) -> Result {
        let key = id(a, "id")?;
        let rows = self
            .rows(
                &format!("SELECT {FIELDS} FROM messages WHERE id=?"),
                json!([blob(&key)]),
            )
            .await?;
        let Some(row) = rows.first() else {
            return Ok(Value::Null);
        };
        let msg = record(row)?;
        Ok(if self.message_visible(&msg) {
            msg
        } else {
            Value::Null
        })
    }
    pub(crate) async fn pending_messages(&self) -> Result {
        let rows = self
            .rows(
                &format!(
                    "SELECT {FIELDS} FROM messages WHERE status<>0 ORDER BY local_id LIMIT 500"
                ),
                json!([]),
            )
            .await?;
        Ok(Value::Array(
            rows.iter().map(record).collect::<Result<Vec<_>>>()?,
        ))
    }
    pub(crate) async fn load_page(&self, cid: &str, before: i64, limit: i64) -> Result {
        // 只保留一个小的最新窗口；历史页和大正文不在内存中长期驻留。
        if before == MAX_SEQ {
            if let Some((key, size, page)) = &*self.window.borrow() {
                if key == cid && *size == limit {
                    return Ok(page.clone());
                }
            }
        }
        let floor = seq(&self.state(cid)?["history_visible_from_seq"])?;
        let result = self
            .db(
                vec![
                    sql(
                        &format!(
                            "SELECT {FIELDS} FROM messages WHERE conversation_id=? AND seq>=? AND seq<?
                          ORDER BY seq DESC LIMIT ?"
                        ),
                        json!([blob(cid), floor, before, limit + 1]),
                    ),
                    sql(
                        &format!(
                            "SELECT {FIELDS} FROM messages WHERE conversation_id=? AND seq IS NULL
                          AND ?=1 ORDER BY local_id DESC LIMIT 100"
                        ),
                        json!([blob(cid), (before == MAX_SEQ) as i32]),
                    ),
                    sql(
                        "SELECT start_seq,end_seq FROM message_ranges WHERE id=? AND start_seq<?
                 ORDER BY end_seq DESC LIMIT 1",
                        json!([blob(cid), before]),
                    ),
                    sql(
                        "SELECT m.data FROM messages m JOIN topics t ON t.source_id=m.id
                 WHERE t.id=? AND m.revoked=0",
                        json!([blob(cid)]),
                    ),
                ],
                false,
            )
            .await?;
        let stored = array(&result[0])?;
        let mut items = stored
            .iter()
            .take(limit as usize)
            .rev()
            .map(record)
            .collect::<Result<Vec<_>>>()?;
        let range = &result[2][0];
        let head = self.state(cid)?;
        if floor != seq(&head["history_visible_from_seq"])? {
            return Err("stale_response".into());
        }
        let ceiling = (before - 1).min(seq(&head["last_message_seq"])?);
        let start = range["start_seq"].as_i64().unwrap_or(ceiling + 1);
        let covered = range["end_seq"].as_i64().unwrap_or(0) >= ceiling
            && (start <= floor
                || items.len() >= limit as usize && items[0]["seq"].as_i64() >= Some(start));
        let pending = array(&result[1])?
            .iter()
            .rev()
            .map(record)
            .collect::<Result<Vec<_>>>()?;
        // 服务端确认没有更早记录时，区间从可见起点开始；序号空洞不是历史页。
        let has_more = stored.len() > limit as usize || start > floor;
        items.extend(pending);
        let source = if !has_more {
            array(&result[3])?.first().map(decode).transpose()?
        } else {
            None
        };
        let page = json!({
            "messages":items, "hasMoreBefore":has_more,
            "hasMoreAfter":before<=seq(&head["last_message_seq"])?,
            "gap":!covered && ceiling>=floor, "sourceMessage":source
        });
        if before == MAX_SEQ && page.to_string().len() <= 512 * 1024 {
            self.window
                .replace(Some((cid.to_owned(), limit, page.clone())));
        }
        Ok(page)
    }
    pub(crate) async fn list_messages(&self, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let limit = seq(a.get("limit").unwrap_or(&json!(30)))?;
        let before = match a.get("beforeSeq") {
            Some(n) => seq(n)?,
            None => MAX_SEQ,
        };
        if !(1..=100).contains(&limit) || before == 0 {
            return Err("invalid_range".into());
        }
        if let Some(after) = a.get("afterSeq") {
            if a.get("beforeSeq").is_some() {
                return Err("invalid_range".into());
            }
            return self
                .after_page(
                    &cid,
                    seq(after)?,
                    limit,
                    a["refresh"] == true,
                    a["localOnly"] == true,
                    p,
                )
                .await;
        }
        if self.state(&cid).is_ok() {
            let local = self.load_page(&cid, before, limit).await?;
            if a["localOnly"] == true {
                return Ok(local);
            }
            let needs_source = self.state(&cid)?["type"] == "topic"
                && local["sourceMessage"].is_null()
                && local["hasMoreBefore"] == false
                && self.online.get();
            if !needs_source
                && a["refresh"] != true
                && (local["gap"] == false || !array(&local["messages"])?.is_empty())
            {
                if local["gap"] == true && self.online.get() {
                    let c = self.clone();
                    self.spawn(async move {
                        if let Err(code) = c.at(LOW).fetch_history(&cid, before, limit, LOW).await {
                            c.emit("sync.failed", json!({"code":code}));
                        }
                    });
                }
                return Ok(local);
            }
        }
        if a["localOnly"] == true {
            return Err("conversation_unavailable".into());
        }
        if !self.online.get() {
            return Err("offline".into());
        }
        self.fetch_history(&cid, before, limit, p).await?;
        self.load_page(&cid, before, limit).await
    }
    pub(super) async fn fetch_history(
        &self,
        cid: &str,
        before: i64,
        limit: i64,
        p: usize,
    ) -> Result<()> {
        if self.state(cid).is_err() {
            let _sync = self.sync_lock.lock().await;
            self.states(&[cid.to_owned()], p).await?;
        }
        let state = self.state(cid)?;
        let head = seq(&state["last_message_seq"])?;
        let mut q = json!({"id":cid,"limit":limit});
        if before != MAX_SEQ {
            q["before_seq"] = json!(before);
        }
        let generation = self.conversations.borrow().generation;
        let result = self.sync_item("messages", q, p).await?;
        let items = array(&result["messages"])?;
        if !result["page"]["has_more_before"].is_boolean() || items.len() > limit as usize {
            return Err("bad_response".into());
        }
        let first = items.first().map(|m| seq(&m["seq"])).transpose()?;
        let last = items
            .last()
            .map(|m| seq(&m["seq"]))
            .transpose()?
            .unwrap_or(0);
        let floor = seq(&state["history_visible_from_seq"])?;
        let start = if result["page"]["has_more_before"] == false {
            floor
        } else {
            first.unwrap_or(floor)
        };
        let end = head.max(last).min(before - 1);
        let mut extra = vec![];
        if let Some(source) = result.get("source_message") {
            let parent = id(&state, "parent_conversation_id")?;
            if source["id"] != state["source_message_id"]
                || source["seq"] != state["source_message_seq"]
            {
                return Err("bad_source".into());
            }
            extra.push(save_message(&parent, source, self.now.get(), false)?);
        }
        // 最新页只建立追赶起点，不能把页尾当作已同步水位。下一次从起点按 next_seq 确认。
        if before == MAX_SEQ {
            extra.push(sql(
                "INSERT OR IGNORE INTO conversation_sync(id,base,msg) VALUES(?,?,0)",
                json!([blob(cid), start - 1]),
            ));
        }
        self.commit_page(cid, items, Some((start, end)), extra, generation)
            .await?;
        Ok(())
    }
}
