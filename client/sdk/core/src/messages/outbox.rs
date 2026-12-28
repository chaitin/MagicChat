use super::*;
use std::future::Future;

impl Client {
    // 只重试可重复执行的本地读写，写入许可在两次尝试之间释放，不重发 HTTP。
    async fn retry_storage<T, F: Future<Output = Result<T>>>(
        &self,
        mut operation: impl FnMut() -> F,
    ) -> Result<T> {
        for delay in [250, 500, 1000] {
            match operation().await {
                Err(code) if code == "storage" => self.io("delay", json!(delay)).await?,
                result => return result,
            };
            if !self.ready.get() {
                return Err("closed".into());
            }
        }
        operation().await
    }

    pub(crate) async fn send(&self, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let consume = a
            .get("consumeDraft")
            .map(|v| seq(&v["revision"]))
            .transpose()?;
        let generation = self.conversations.borrow().generation;
        let admission = self.outbox.admit(&cid).await?;
        self.check_send_access(&cid, generation)?;
        let key = self.io("uuid", Value::Null).await?;
        let key = uuid(key.as_str().ok_or("invalid_id")?)?;
        let sender = self.account.borrow().clone();
        let mut msg = json!({
            "client_message_id":key, "sender":{"id":sender,"type":"user"},
            "conversation_id":cid, "body":a["body"], "localCreatedAt":self.now.get()
        });
        if a.get("replyToMessageId").is_some() {
            msg["reply_to_message_id"] = json!(id(a, "replyToMessageId")?);
        }
        if let Some(kind) = a["kind"].as_str() {
            let upload = self.stage_attachment(&key, kind, a).await?;
            let mut body = upload["fields"].clone();
            body["type"] = json!(kind);
            body["name"] = upload["name"].clone();
            body["size_bytes"] = upload["sizeBytes"].clone();
            body["content_type"] = upload["contentType"].clone();
            msg["body"] = body;
            msg["attachment"] = upload;
        } else if text(&a["body"], "type")? == "sticker" {
            let key = protocol::sticker_id(&a["body"]["sticker_id"])?;
            msg["body"] = json!({"type":"sticker","sticker_id":key});
        }
        let _guard = self.writer().await;
        // 编辑会话提交必须仍拥有所观察的版本。普通 send + consumeDraft 允许只发送不清除。
        let mut following = None;
        if a["requireDraft"] == true {
            let revision = consume.ok_or("invalid_revision")?;
            let rows = self
                .rows(
                    "SELECT data FROM drafts WHERE conversation_id=? AND updated_at=?",
                    json!([blob(&cid), revision]),
                )
                .await?;
            let saved = store::decode(rows.first().ok_or("draft_changed")?)?;
            if saved["review"] == "text" && saved["following"].is_object() {
                following = Some(saved["following"].to_string());
            }
        }
        let stmt = sql(
            &format!("INSERT INTO messages(conversation_id,sender_type,sender_id,client_message_id,data,status,created)
                      VALUES (?,'user',?,?,?,1,?) RETURNING {FIELDS}"),
            json!([blob(&cid),blob(&sender),key,msg.to_string(),self.now.get()]),
        );
        let mut writes = vec![stmt];
        if let Some(revision) = consume {
            // 受理与下一句的提升（或清空）必须共同提交或回滚。
            writes.push(if let Some(next) = &following {
                let next_revision = self.now.get().max(self.last_draft_revision.get()+1).max(revision+1);
                sql("UPDATE drafts SET data=?,updated_at=? WHERE conversation_id=? AND updated_at=? RETURNING updated_at",json!([next,next_revision,blob(&cid),revision]))
            } else { sql(
                "DELETE FROM drafts WHERE conversation_id=? AND updated_at=? RETURNING updated_at",
                json!([blob(&cid), revision]),
            ) });
        }
        let result = match self.check_send_access(&cid, generation) {
            Ok(()) => self.db(writes, true).await,
            Err(code) => Err(code),
        };
        drop(_guard);
        if result.is_err() && msg["attachment"].is_object() {
            let _ = self.discard(&key, true).await;
        }
        let result = result?;
        let mut pending = record(&result[0][0])?;
        if consume.is_some() {
            let consumed = !array(&result[1])?.is_empty();
            if consumed && following.is_some() {
                let revision = seq(&result[1][0]["updated_at"])?;
                self.last_draft_revision.set(revision);
                pending["draftRevision"] = json!(revision);
            }
            pending["draftConsumed"] = json!(consumed);
            if consumed {
                self.emit("draft.changed", json!({"conversationId":cid}));
            }
        }
        self.stop_typing(Some(&cid));
        self.emit("message.send_status_changed", pending.clone());
        drop(admission);
        self.wake_sender(cid, p);
        Ok(pending)
    }
    pub(crate) async fn retry(&self, local: i64) -> Result {
        let _guard = self.writer().await;
        let reset = sql(
            &format!(
                "UPDATE messages SET status=1, next_retry=NULL, retries=0, error=NULL
                      WHERE local_id=? AND status=3 RETURNING {FIELDS}"
            ),
            json!([local]),
        );
        let result = self.db(vec![reset], true).await?;
        let pending = record(&result[0][0]).map_err(|_| "not_failed")?;
        self.wake_sender(id(&pending, "conversation_id")?, HIGH);
        self.emit("message.send_status_changed", pending.clone());
        Ok(pending)
    }
    pub(crate) fn resume_sends(&self) {
        let c = self.clone();
        self.spawn(async move {
            match c
                .retry_storage(|| {
                    c.rows(
                        "SELECT DISTINCT conversation_id FROM messages WHERE status IN (1,2)",
                        json!([]),
                    )
                })
                .await
            {
                Ok(rows) => {
                    for r in rows {
                        if let Ok(cid) = id(&r, "conversation_id") {
                            c.wake_sender(cid, NORMAL);
                        }
                    }
                }
                Err(code) => c.emit("outbox.failed", json!({"code":code})),
            }
        });
    }
    fn wake_sender(&self, cid: String, p: usize) {
        if !self.online.get() {
            return;
        }
        // 同会话只允许一个发送者；读队列期间的新写入要再检查一次。
        if self
            .outbox
            .sending
            .borrow_mut()
            .insert(cid.clone(), true)
            .is_some()
        {
            return;
        }
        let c = self.clone();
        self.spawn(async move {
            while c.online.get() {
                c.outbox.sending.borrow_mut().insert(cid.clone(), false);
                match c.at(p).deliver_one(&cid, p).await {
                    Ok(true) => continue,
                    Ok(false) if c.outbox.sending.borrow().get(&cid) == Some(&true) => continue,
                    Ok(false) => break,
                    Err(code) => {
                        c.emit("outbox.failed", json!({"conversationId":cid,"code":code}));
                        break;
                    }
                }
            }
            c.outbox.sending.borrow_mut().remove(&cid);
        });
    }
    async fn deliver_one(&self, cid: &str, p: usize) -> Result<bool> {
        let generation = self.conversations.borrow().generation;
        let query = format!(
            "SELECT {FIELDS}, retries, next_retry FROM messages
                      WHERE conversation_id=? AND status IN (1,2) ORDER BY local_id LIMIT 1"
        );
        let rows = self
            .retry_storage(|| self.rows(&query, json!([blob(cid)])))
            .await?;
        let Some(row) = rows.first() else {
            return Ok(false);
        };
        let wait = row["next_retry"].as_i64().unwrap_or(0) - self.now.get();
        if wait > 0 {
            self.io("delay", json!(wait.min(30000))).await?;
            return Ok(true);
        }
        let message = record(row)?;
        let mut upload = message["attachment"].clone();
        let result = self
            .post_pending(cid, &message, &mut upload, p, generation)
            .await;
        if !self.ready.get() {
            return Ok(false);
        }
        let error = match result {
            Ok(response) => match self
                .retry_storage(|| {
                    self.confirm_delivery(cid, &message, response["message"].clone(), &upload)
                })
                .await
            {
                Ok(()) => return Ok(true),
                Err(code) if code == "bad_receipt" => code,
                Err(code) => return Err(code),
            },
            Err(code) if matches!(code.as_str(), "bad_response" | "unsafe_integer") => {
                "bad_receipt".into()
            }
            Err(code) => code,
        };
        if error == "bad_receipt" && self.online.get() {
            // 先查服务端已提交的消息。此处不能持有 writer，补拉需要同一把写入许可。
            if let Err(code) = self.synchronize(vec![cid.to_owned()], p).await {
                self.emit("sync.failed", json!({"conversationId":cid,"code":code}));
            }
        }
        if !self.online.get() || !self.ready.get() {
            return Ok(false);
        }
        self.retry_storage(|| self.record_failure(row, &error))
            .await?;
        Ok(true)
    }

    async fn post_pending(
        &self,
        cid: &str,
        message: &Value,
        upload: &mut Value,
        p: usize,
        generation: u64,
    ) -> Result {
        let mut body =
            json!({"client_message_id":message["client_message_id"],"body":message["body"]});
        if let Some(reply) = message.get("reply_to_message_id") {
            body["reply_to_message_id"] = reply.clone();
        }

        if upload.is_object() {
            let suffix = match upload["field"].as_str() {
                Some("file") => "files",
                Some("image") => "images",
                Some("video") => "videos",
                Some("voice") => "voices",
                _ => return Err("bad_row".into()),
            };
            upload["fields"]["client_message_id"] = message["client_message_id"].clone();
            if let Some(reply) = message.get("reply_to_message_id") {
                upload["fields"]["reply_to_message_id"] = reply.clone()
            }
            self.post_file(
                &format!("/conversations/{cid}/messages/{suffix}"),
                upload,
                Some((cid, generation)),
            )
            .await
        } else {
            self.http_request(json!({"method":"POST","path":format!("/conversations/{cid}/messages"),"body":body}),p,Some((cid,generation)))
                .await
        }
    }
}
