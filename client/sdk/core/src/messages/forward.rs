use super::*;

fn ids(v: &Value, limit: usize) -> Result<Vec<String>> {
    let input = array(v)?;
    if input.is_empty() || input.len() > limit {
        return Err("invalid_forward".into());
    }
    let mut seen = HashSet::new();
    let mut out = vec![];
    for raw in input {
        let item = uuid(raw.as_str().ok_or("invalid_id")?)?;
        if seen.insert(item.clone()) {
            out.push(item)
        }
    }
    Ok(out)
}
impl Client {
    pub(crate) async fn forward(&self, a: &Value, p: usize) -> Result {
        let source = id(a, "sourceConversationId")?;
        let key = id(a, "clientForwardId")?;
        let messages = ids(&a["messageIds"], 50)?;
        let targets = ids(&a["targetConversationIds"], 20)?;
        let mode = a["mode"].as_str().unwrap_or("separate");
        if !matches!(mode, "separate" | "merged") || (mode == "merged" && messages.len() < 2) {
            return Err("invalid_forward".into());
        }
        let generation = self.conversations.borrow().generation;
        let response = self
            .http(
                "POST",
                &format!("/conversations/{source}/messages/forward"),
                json!({"message_ids":messages,"target_conversation_ids":targets,
                   "mode":mode,"client_forward_id":key}),
                p,
            )
            .await?;
        let mut waiting = targets.into_iter().collect::<HashSet<_>>();
        let mut results = vec![];
        let mut sent = 0;
        for item in array(&response["results"])? {
            let cid = id(item, "conversation_id")?;
            if !waiting.remove(&cid) {
                return Err("bad_response".into());
            }
            match item["status"].as_str() {
                Some("sent") => {
                    let rows = array(&item["messages"])?;
                    if rows.is_empty() || rows.iter().any(|row| row["conversation_id"] != cid) {
                        return Err("bad_response".into());
                    }
                    // 远端已确认，不能因本地写入失败向用户报告转发失败或另发一次。
                    let pending = match self.commit_page(&cid, rows, None, vec![], generation).await
                    {
                        Ok(_) => false,
                        Err(code) => {
                            self.emit("sync.failed", json!({"conversationId":cid,"code":code}));
                            true
                        }
                    };
                    self.dirty(cid.clone());
                    sent += 1;
                    results.push(json!({
                        "conversationId":cid, "status":"sent", "syncPending":pending,
                        "messageIds":rows.iter().map(|r|&r["id"]).collect::<Vec<_>>()
                    }));
                }
                Some("failed") if item["error"]["code"].is_string() => results
                    .push(json!({"conversationId":cid,"status":"failed","error":item["error"]})),
                _ => return Err("bad_response".into()),
            }
        }
        if !waiting.is_empty()
            || response["sent_count"] != sent
            || response["failed_count"] != results.len() - sent
        {
            return Err("bad_response".into());
        }
        Ok(
            json!({"clientForwardId":key,"sentCount":sent,"failedCount":results.len()-sent,"results":results}),
        )
    }
}
