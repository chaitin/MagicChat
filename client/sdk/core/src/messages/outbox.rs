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
    // 保留原上传副本供预览和另存。只有转换副本已写完、原行仍失败时，才原子地切换投递内容。
    pub(crate) async fn retry_image(&self, a: &Value) -> Result {
        let cid = id(a, "conversationId")?;
        let local = seq(&a["localId"])?;
        let key = id(a, "clientMessageId")?;
        let generation = self.conversations.borrow().generation;
        self.check_send_access(&cid, generation)?;
        let sender = self.account.borrow().clone();
        let filter = "local_id=? AND conversation_id=? AND sender_type='user' AND sender_id=?
            AND client_message_id=? AND status=3 AND id IS NULL AND seq IS NULL AND revoked=0
            AND json_extract(data,'$.attachment.field')='image'
            AND json_extract(data,'$.attachment.key')=client_message_id
            AND json_type(data,'$.attachment.prepared') IS NULL";
        let params = json!([local, blob(&cid), blob(&sender), key]);
        if self
            .rows(
                &format!("SELECT local_id FROM messages WHERE {filter}"),
                params.clone(),
            )
            .await?
            .is_empty()
        {
            return Err("not_failed".into());
        }
        let prepared = self.new_file_key().await?;
        let size = self
            .stage_file(&prepared, &text(a, "source")?, 5 * 1024 * 1024)
            .await?;
        let upload = json!({"key":prepared,"field":"image","contentType":"image/webp","name":"image.webp","sizeBytes":size});
        let guard = self.writer().await;
        let updated = async {
            self.check_send_access(&cid, generation)?;
            let mut args = vec![Value::String(upload.to_string())];
            args.extend_from_slice(array(&params)?);
            let sql = sql(
                &format!(
                    "UPDATE messages SET data=json_set(data,'$.attachment.prepared',json(?)),
                status=1,next_retry=NULL,retries=0,error=NULL WHERE {filter} RETURNING {FIELDS}"
                ),
                Value::Array(args),
            );
            let result = self.db(vec![sql], true).await?;
            record(&result[0][0]).map_err(|_| "not_failed".to_owned())
        }
        .await;
        drop(guard);
        let pending = match updated {
            Ok(row) => row,
            Err(error) => {
                let _ = self.discard(&prepared, true).await;
                return Err(error);
            }
        };
        self.emit("message.send_status_changed", pending.clone());
        self.wake_sender(cid, HIGH);
        Ok(pending)
    }
    pub(crate) async fn delete_failed(&self, a: &Value) -> Result {
        let cid = id(a, "conversationId")?;
        let local = seq(&a["localId"])?;
        let key = id(a, "clientMessageId")?;
        let generation = self.conversations.borrow().generation;
        let guard = self.writer().await;
        self.check_send_access(&cid, generation)?;
        let sender = self.account.borrow().clone();
        // 与重试、同步和迟到的确认共用写锁，不能用过时的界面状态删除已送达消息。
        let remove = sql(
            "DELETE FROM messages WHERE local_id=? AND conversation_id=? AND sender_type='user'
             AND sender_id=? AND client_message_id=? AND status=3 AND id IS NULL AND seq IS NULL
             AND revoked=0 RETURNING json_extract(data,'$.attachment') AS upload",
            json!([local, blob(&cid), blob(&sender), key]),
        );
        let result = self.db(vec![remove], true).await?;
        let row = array(&result[0])?.first().ok_or("not_failed")?;
        drop(guard);
        self.emit("messages.changed", json!({"conversationId":cid}));
        let upload = row["upload"]
            .as_str()
            .and_then(|v| serde_json::from_str::<Value>(v).ok())
            .unwrap_or_default();
        if upload["key"] == key {
            self.invalidate_files();
            self.discard_prepared_image(&upload).await;
            if let Err(code) = self.discard(&key, true).await {
                // 记录已删除，孤立的暂存文件可在下次启动时清理。
                self.emit("attachment.error", json!({"code":code}));
            }
        }
        Ok(Value::Null)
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
        let local = seq(&row["local_id"])?;
        let message = record(row)?;
        let (wake, confirmed) = oneshot::channel();
        self.outbox.awaiting_ack.borrow_mut().insert(local, wake);
        let wait = row["next_retry"].as_i64().unwrap_or(0) - self.now.get();
        if wait > 0 {
            let delay = self.io("delay", json!(wait.min(30000)));
            futures::pin_mut!(delay);
            let result = futures::future::select(delay, confirmed).await;
            self.outbox.awaiting_ack.borrow_mut().remove(&local);
            if let futures::future::Either::Left((result, _)) = result {
                result?;
            }
            return Ok(true);
        }
        let sender = self.clone();
        let room = cid.to_owned();
        let request = Box::pin(async move {
            let result = sender
                .post_pending(&room, &message, p, generation, local)
                .await;
            (message, result)
        });
        let (message, result) = match futures::future::select(confirmed, request).await {
            futures::future::Either::Left((_, remaining)) => {
                // 上传/HTTP 许可由原任务释放；迟到结果不再参与状态更新和附件清理。
                self.spawn(async move {
                    let _ = remaining.await;
                });
                return Ok(true);
            }
            futures::future::Either::Right((response, _)) => {
                self.outbox.awaiting_ack.borrow_mut().remove(&local);
                response
            }
        };
        if !self.ready.get() {
            return Ok(false);
        }
        let error = match result {
            Ok(response) => match self
                .retry_storage(|| {
                    self.confirm_delivery(
                        cid,
                        &message,
                        response["message"].clone(),
                        &message["attachment"],
                    )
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
        p: usize,
        generation: u64,
        local: i64,
    ) -> Result {
        let mut body =
            json!({"client_message_id":message["client_message_id"],"body":message["body"]});
        if let Some(reply) = message.get("reply_to_message_id") {
            body["reply_to_message_id"] = reply.clone();
        }

        let original = &message["attachment"];
        if original.is_object() {
            let mut upload = original.clone();
            if let Some(prepared) = original.get("prepared") {
                upload = prepared.clone();
                upload["fields"] = original["fields"].clone();
            }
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
                &upload,
                Some((cid, generation, local)),
            )
            .await
        } else {
            self.http_request(json!({"method":"POST","path":format!("/conversations/{cid}/messages"),"body":body}),p,Some((cid,generation,local)))
                .await
        }
    }
}
