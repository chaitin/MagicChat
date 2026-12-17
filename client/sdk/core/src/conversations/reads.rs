use super::*;

pub(crate) fn effective(v: &Value) -> i64 {
    v["last_read_seq"]
        .as_i64()
        .unwrap_or(0)
        .max(v["pending_read_seq"].as_i64().unwrap_or(0))
        .max(v["history_visible_from_seq"].as_i64().unwrap_or(1) - 1)
}
pub(super) fn merge(v: &mut Value, old: &Value) {
    if v["type"] == "topic" && v["participating"] != true {
        return;
    }
    let confirmed = old["last_read_seq"]
        .as_i64()
        .unwrap_or(0)
        .max(v["last_read_seq"].as_i64().unwrap_or(0));
    v["last_read_seq"] = json!(confirmed);
    if old["pending_read_seq"]
        .as_i64()
        .is_some_and(|n| n > confirmed)
    {
        v["pending_read_seq"] = old["pending_read_seq"].clone()
    }
}

impl Client {
    pub(crate) async fn mark_read(&self, a: &Value) -> Result {
        let cid = id(a, "conversationId")?;
        let n = seq(&a["upToSeq"])?;
        let _guard = self.writer().await;
        let mut state = self.state(&cid)?;
        if n > seq(&state["last_message_seq"])? {
            return Err("invalid_sequence".into());
        }
        if state["type"] == "topic" && state["participating"] != true {
            return Err("not_participating".into());
        }
        if n > effective(&state) {
            state["pending_read_seq"] = json!(n);
            self.save_read(&cid, &state).await?;
        }
        self.resume_reads();
        Ok(json!({"lastReadSeq":effective(&state),"pending":state["pending_read_seq"].is_number()}))
    }
    async fn save_read(&self, cid: &str, v: &Value) -> Result<()> {
        self.db(vec![state_sql(cid, v)], true).await?;
        self.state(cid)?;
        self.conversations
            .borrow_mut()
            .data
            .insert(cid.to_string(), v.clone());
        self.emit("conversations.changed", json!({"ids":[cid],"removed":[]}));
        Ok(())
    }
    pub(crate) fn resume_reads(&self) {
        if !self.online.get() || self.flushing_reads.replace(true) {
            return;
        }
        let c = self.at(NORMAL);
        self.spawn(async move {
            let mut delay = 50;
            loop {
                if c.io("delay", json!(delay)).await.is_err() || !c.online.get() || !c.ready.get() {
                    break;
                }
                let pending = c
                    .conversations
                    .borrow()
                    .data
                    .iter()
                    .filter_map(|(id, v)| Some((id.clone(), v["pending_read_seq"].as_i64()?)))
                    .collect::<Vec<_>>();
                if pending.is_empty() {
                    break;
                }
                let mut failed = false;
                for (cid, n) in pending {
                    if !c.online.get() || !c.ready.get() {
                        break;
                    }
                    if c.state(&cid).is_ok_and(|v| v["pending_read_seq"] == n) {
                        if let Err(code) = c.flush_read(&cid, n).await {
                            failed = true;
                            c.emit(
                                "read.failed",
                                json!({"conversationId":cid,"code":code,"retrying":true}),
                            );
                        }
                    }
                }
                delay = if failed {
                    (delay * 2).clamp(500, 30000)
                } else {
                    50
                };
            }
            c.flushing_reads.set(false);
        });
    }
    async fn flush_read(&self, cid: &str, n: i64) -> Result<()> {
        let generation = self.conversations.borrow().generation;
        let response = self
            .http(
                "POST",
                &format!("/conversations/{cid}/read"),
                json!({"up_to_seq":n}),
                NORMAL,
            )
            .await;
        let _guard = self.writer().await;
        if self.conversations.borrow().generation != generation {
            // 失权后重新加入的同名会话不能继承上一次授权期间的回执。
            return Ok(());
        }
        let Ok(mut v) = self.state(cid) else {
            return Ok(());
        };
        if !v["pending_read_seq"].is_number() {
            return Ok(());
        }
        match response {
            Ok(reply) => {
                let ack = seq(&reply["last_read_seq"])?;
                if ack < n || reply.get("conversation_id").is_some_and(|id| id != cid) {
                    return Err("bad_response".into());
                }
                v["last_read_seq"] = json!(ack.max(v["last_read_seq"].as_i64().unwrap_or(0)));
                // 旧回执只确认自己的范围，不得吞掉新的已读。
                if v["pending_read_seq"].as_i64() <= Some(ack) {
                    v.as_object_mut().unwrap().remove("pending_read_seq");
                }
                self.save_read(cid, &v).await?;
                self.emit(
                    "read.confirmed",
                    json!({"conversationId":cid,"upToSeq":ack}),
                );
            }
            // 失败只针对本次提交。若已受理更大的位置，保留它并由下一轮提交。
            // 权限相关响应额外校准会话；确实失权时统一清除整个会话。
            Err(code) if v["pending_read_seq"] != n => {
                if matches!(
                    code.as_str(),
                    "forbidden"
                        | "conversation_unavailable"
                        | "conversation_not_found"
                        | "not_found"
                        | "access_denied"
                ) {
                    self.dirty(cid.to_string());
                }
            }
            Err(code)
                if matches!(
                    code.as_str(),
                    "forbidden"
                        | "conversation_unavailable"
                        | "conversation_not_found"
                        | "not_found"
                        | "access_denied"
                        | "invalid_request"
                ) =>
            {
                v.as_object_mut().unwrap().remove("pending_read_seq");
                self.save_read(cid, &v).await?;
                self.emit(
                    "read.failed",
                    json!({"conversationId":cid,"code":code,"retrying":false}),
                );
                self.dirty(cid.to_string());
            }
            Err(code) => return Err(code),
        }
        Ok(())
    }
}
