use super::*;

// 成功的 HTTP 响应并不一定是本条消息的回执。校验失败不能确认或移除待发任务。
fn receipt_id(cid: &str, pending: &Value, data: &Value) -> Result<String> {
    let valid = data["client_message_id"] == pending["client_message_id"]
        && data["sender"]["id"] == pending["sender"]["id"]
        && data["sender"]["type"] == "user"
        && id(data, "conversation_id").is_ok_and(|s| s == cid)
        && seq(&data["seq"]).is_ok_and(|n| n > 0)
        && (data["body"].is_object() || data["revoked_at"].is_string());
    if !valid {
        return Err("bad_receipt".into());
    }
    id(data, "id").map_err(|_| "bad_receipt".into())
}

impl Client {
    pub(super) async fn confirm_delivery(
        &self,
        cid: &str,
        pending: &Value,
        mut data: Value,
        upload: &Value,
    ) -> Result<()> {
        let mid = receipt_id(cid, pending, &data)?;
        let revoked = !data["revoked_at"].is_null();
        if revoked {
            data.as_object_mut().unwrap().retain(|k, _| {
                !matches!(
                    k.as_str(),
                    "body" | "summary" | "editable_body" | "reply_to" | "reactions" | "choice"
                )
            });
        }
        let local = &pending["localId"];
        let generation = self.conversations.borrow().generation;
        let guard = self.writer().await;
        // 远端已经成功，不能重发，也不能让迟到回执把已隔离的正文写回历史。
        if self.state(cid).is_ok() && !self.message_visible(&data) {
            let deleted=self.db(vec![sql("DELETE FROM messages WHERE local_id=? AND status IN (1,2) RETURNING local_id",json!([local]))],true).await?;
            drop(guard);
            if !array(&deleted[0])?.is_empty() {
                self.finish_send(cid,generation,upload,&Value::Null,json!({"conversationId":cid,"localId":local,"id":mid,"client_message_id":pending["client_message_id"],"sendStatus":"sent"})).await;
            }
            return Ok(());
        }
        // 同一 id 或序号已属于其他行时，不能覆盖它；与 WS 先到的正常确认区分开。
        let update = sql(
            &format!(
                "UPDATE OR IGNORE messages SET id=?,seq=?,data=?,revoked=?,status=0,
                 next_retry=NULL,error=NULL WHERE local_id=? AND status IN (1,2) RETURNING {FIELDS}"
            ),
            json!([
                blob(&mid),
                data["seq"],
                data.to_string(),
                revoked as i32,
                local
            ]),
        );
        let saved = self.db(vec![update], true).await?;
        let Some(confirmed) = array(&saved[0])?.first() else {
            let rows = self
                .rows(
                    "SELECT status FROM messages WHERE local_id=?",
                    json!([local]),
                )
                .await?;
            let Some(current) = rows.first() else {
                return Ok(());
            };
            if matches!(current["status"].as_i64(), Some(1 | 2)) {
                return Err("bad_receipt".into());
            }
            // 更新未命中时，确认或撤权已由另一条路径完成，不能再次移动暂存文件。
            return Ok(());
        };
        drop(guard);
        self.dirty(cid.to_owned());
        self.finish_send(cid, generation, upload, &data, record(confirmed)?)
            .await;
        Ok(())
    }

    // 只有把待发转为已确认的那笔事务负责收尾。文件 I/O 不占用业务写入许可。
    pub(super) async fn finish_send(
        &self,
        cid: &str,
        generation: u64,
        upload: &Value,
        msg: &Value,
        event: Value,
    ) {
        if upload.is_object() {
            let body = if msg["revoked_at"].is_null()
                && !self.conversations.borrow().revoked_since(cid, generation)
            {
                &msg["body"]
            } else {
                &Value::Null
            };
            self.sent_file(upload, body).await;
        }
        if self.ready.get() && !self.conversations.borrow().revoked_since(cid, generation) {
            let event = if event["seq"].is_number()
                && self.state(cid).is_ok()
                && !self.message_visible(&event)
            {
                json!({"conversationId":cid,"localId":event["localId"],"id":event["id"],"client_message_id":event["client_message_id"],"sendStatus":"sent"})
            } else {
                event
            };
            self.emit("message.send_status_changed", event);
        }
    }

    pub(super) async fn record_failure(&self, row: &Value, code: &str) -> Result<()> {
        let retries = row["retries"].as_u64().unwrap_or(0) + 1;
        let retry = match code {
            "bad_receipt" => retries == 1,
            "network" | "rate_limited" | "busy" | "internal_error" => retries <= 6,
            _ => false,
        };
        let next = retry.then(|| self.now.get() + (500_i64 << retries.min(5)));
        // 同步、撤权或 WS 已经改变了这一行时，迟到的失败不得回退其状态。
        let _guard = self.writer().await;
        let update = sql(
            &format!(
                "UPDATE messages SET status=?,retries=?,next_retry=?,error=?
                 WHERE local_id=? AND status IN (1,2) RETURNING {FIELDS}"
            ),
            json!([
                if retry { 2 } else { 3 },
                retries,
                next,
                code,
                row["local_id"]
            ]),
        );
        let saved = self.db(vec![update], true).await?;
        if let Some(row) = array(&saved[0])?.first() {
            self.emit("message.send_status_changed", record(row)?);
        }
        Ok(())
    }
}
