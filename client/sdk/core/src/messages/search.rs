use super::*;

fn cursor(a: &Value) -> Result<(i64, i64)> {
    let Some(v) = a.get("cursor").filter(|v| !v.is_null()) else {
        return Ok((MAX_SEQ, MAX_SEQ));
    };
    let (time, key) = v
        .as_str()
        .and_then(|s| s.split_once(':'))
        .ok_or("invalid_cursor")?;
    let parse = |s: &str| {
        s.parse::<i64>()
            .ok()
            .filter(|v| v.abs_diff(0) <= MAX_SEQ as u64)
            .ok_or("invalid_cursor")
    };
    Ok((parse(time)?, parse(key)?))
}
impl Client {
    pub(crate) async fn search_messages(&self, a: &Value, files: bool, request: u64) -> Result {
        let cid = a
            .get("conversationId")
            .map(|_| id(a, "conversationId"))
            .transpose()?;
        if files && cid.is_none() {
            return Err("invalid_conversationId".into());
        }
        let keyword = a["keyword"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if (!files && keyword.is_empty()) || keyword.chars().count() > 256 {
            return Err("invalid_keyword".into());
        }
        let limit = seq(a.get("limit").unwrap_or(&json!(30)))?;
        if !(1..=100).contains(&limit) {
            return Err("invalid_range".into());
        }
        let mut filter = String::new();
        let mut args = vec![];
        if let Some(cid) = &cid {
            self.state(cid)?;
            filter.push_str(" AND conversation_id=?");
            args.push(blob(cid));
        }
        if files {
            let kind = a["type"].as_str().unwrap_or("file");
            if !matches!(kind, "file" | "image" | "video" | "voice") {
                return Err("invalid_type".into());
            }
            filter.push_str(" AND body_type=?");
            args.push(json!(kind));
        }
        // 先限制扫描行数，再匹配关键词。即使无命中也能让出数据库并响应取消。
        let query = format!(
            "WITH batch AS MATERIALIZED (
                SELECT local_id, sent_ms, instr(search_text,?)>0 AS hit FROM messages
                WHERE status=0 AND revoked=0 {filter} AND (sent_ms,local_id)<(?,?)
                ORDER BY sent_ms DESC,local_id DESC LIMIT 512
             )
             SELECT local_id,sent_ms,hit FROM batch
             WHERE hit OR local_id=(SELECT local_id FROM batch ORDER BY sent_ms,local_id LIMIT 1)
             ORDER BY sent_ms DESC,local_id DESC"
        );
        let (mut time, mut key) = cursor(a)?;
        let generation = self.conversations.borrow().generation;
        let mut ids = vec![];
        while ids.len() <= limit as usize {
            if !self.active.borrow().contains(&request) {
                return Err("cancelled".into());
            }
            let mut params = vec![json!(keyword)];
            params.extend(args.iter().cloned());
            params.extend([json!(time), json!(key)]);
            let matches = self.rows(&query, Value::Array(params)).await?;
            if matches.is_empty() {
                break;
            }
            for row in matches {
                key = seq(&row["local_id"])?;
                time = row["sent_ms"].as_i64().ok_or("bad_row")?;
                if row["hit"] == 1 {
                    ids.push(json!(key));
                    if ids.len() > limit as usize {
                        break;
                    }
                }
            }
        }
        let mut next = None;
        let mut items = vec![];
        if !ids.is_empty() {
            // 最终取正文时再次检查可见性，不能把扫描中途撤回的正文带出去。
            let sql = format!(
                "SELECT m.local_id,m.data,m.status,m.error,m.seq,m.sent_ms
                 FROM messages m INNER JOIN conversations c ON c.id=m.conversation_id
                 WHERE m.local_id IN ({}) AND m.status=0 AND m.revoked=0
                   AND m.seq>=coalesce(json_extract(c.data,'$.history_visible_from_seq'),1)
                 ORDER BY m.sent_ms DESC,m.local_id DESC",
                vec!["?"; ids.len()].join(",")
            );
            let rows = self.rows(&sql, Value::Array(ids)).await?;
            if rows.len() > limit as usize {
                let last = &rows[limit as usize - 1];
                next = Some(format!("{}:{}", last["sent_ms"], last["local_id"]));
            }
            for row in rows.iter().take(limit as usize) {
                let msg = record(row)?;
                if self.message_visible(&msg) {
                    items.push(msg);
                }
            }
        }
        if generation != self.conversations.borrow().generation {
            return Err("stale_response".into());
        }
        Ok(json!({"items":items,"nextCursor":next}))
    }
}
