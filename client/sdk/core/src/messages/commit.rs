use super::*;
impl Client {
    pub(crate) async fn commit_page(
        &self,
        cid: &str,
        items: &[Value],
        coverage: Option<(i64, i64)>,
        mut extra: Vec<Value>,
        generation: u64,
    ) -> Result<bool> {
        let guard = self.writer().await;
        if generation != self.conversations.borrow().generation {
            return Err("stale_response".into());
        }
        let mut state = self.state(cid)?;
        let mut writes = vec![];
        let mut ids = vec![];
        let mut previous = 0;
        for msg in items {
            let pos = seq(&msg["seq"])?;
            if pos < seq(&state["history_visible_from_seq"])? || pos <= previous {
                return Err("bad_order".into());
            }
            previous = pos;
            writes.push(save_message(
                cid,
                msg,
                self.now.get(),
                coverage.is_some() || !extra.is_empty(),
            )?);
            ids.push(id(msg, "id")?);
            if pos >= seq(&state["last_message_seq"])? {
                state["last_message_seq"] = json!(pos);
                state["last_message_at"] = msg["created_at"].clone();
                conversations::set_preview(&mut state, msg);
            }
        }
        if let Some((start, end)) = coverage.filter(|(start, end)| start <= end) {
            self.merge_coverage(cid, start, end, &mut writes).await?;
        }
        let changed = self.state(cid)? != state;
        let has_own = items.iter().any(|msg| {
            msg["sender"]["id"].as_str() == Some(self.account.borrow().as_str())
                && msg["client_message_id"].is_string()
        });
        if has_own {
            writes.insert(
                0,
                sql(
                    "SELECT local_id,json_extract(data,'$.attachment') AS upload FROM messages
                     WHERE conversation_id=? AND status<>0 AND client_message_id IN
                         (SELECT value FROM json_each(?))",
                    json!([
                        blob(cid),
                        json!(items
                            .iter()
                            .filter_map(|m| m["client_message_id"].as_str())
                            .collect::<Vec<_>>())
                        .to_string()
                    ]),
                ),
            );
        }
        if changed {
            writes.push(conversations::state_sql(cid, &state));
        }
        writes.append(&mut extra);
        let mut written = false;
        let mut confirmed = Vec::new();
        if !writes.is_empty() {
            let saved = self.db(writes, true).await?;
            // 单条 WS 回显遇到已有确认行时，UPSERT 不更新且 RETURNING 为空。
            written = !items.is_empty() && saved[usize::from(has_own)][0]["local_id"].is_number();
            if self.state(cid).is_err() {
                return Err("stale_response".into());
            }
            if items.iter().any(|m| !m["revoked_at"].is_null()) {
                self.invalidate_files();
            }
            // WS 回显可能先于 HTTP 回执到达。如果它已合并待发送行，也要发出最终状态。
            if has_own {
                let mut pending = array(&saved[0])?
                    .iter()
                    .filter_map(|r| Some((r["local_id"].as_i64()?, &r["upload"])))
                    .collect::<HashMap<_, _>>();
                for (i, msg) in items.iter().enumerate() {
                    let Some(local) = saved[i + 1][0]["local_id"].as_i64() else {
                        continue;
                    };
                    if let Some(raw) = pending.remove(&local) {
                        let upload = raw
                            .as_str()
                            .and_then(|v| serde_json::from_str::<Value>(v).ok())
                            .unwrap_or_default();
                        confirmed.push((local, msg, upload));
                    }
                }
            }
        }
        if changed {
            self.conversations
                .borrow_mut()
                .data
                .insert(cid.to_owned(), state);
            self.emit("conversations.changed", json!({"ids":[cid],"removed":[]}));
        }
        if !ids.is_empty() {
            self.emit("messages.changed", json!({"conversationId":cid,"ids":ids}));
        }
        drop(guard);
        for (local, msg, upload) in confirmed {
            // 只有确认事务提交后才放行下一条，不再等待退避或尚未返回的 HTTP。
            if let Some(wake) = self.outbox.awaiting_ack.borrow_mut().remove(&local) {
                let _ = wake.send(());
            }
            self.finish_send(cid,generation,&upload,msg,json!({
                "conversationId":cid,"localId":local,"client_message_id":msg["client_message_id"],
                "id":msg["id"],"sendStatus":"sent"
            })).await;
        }
        Ok(written)
    }

    async fn merge_coverage(
        &self,
        cid: &str,
        start: i64,
        end: i64,
        writes: &mut Vec<Value>,
    ) -> Result<()> {
        let merged = self
            .rows(
                "SELECT MIN(start_seq) AS lo, MAX(end_seq) AS hi FROM message_ranges
      WHERE id=? AND end_seq>=? AND start_seq<=?",
                json!([blob(cid), start - 1, end + 1]),
            )
            .await?;
        let a = start.min(merged[0]["lo"].as_i64().unwrap_or(start));
        let b = end.max(merged[0]["hi"].as_i64().unwrap_or(end));
        writes.push(sql(
            "DELETE FROM message_ranges WHERE id=? AND start_seq BETWEEN ? AND ?",
            json!([blob(cid), a, b]),
        ));
        writes.push(sql(
            "INSERT INTO message_ranges VALUES (?,?,?)",
            json!([blob(cid), a, b]),
        ));
        Ok(())
    }
}
