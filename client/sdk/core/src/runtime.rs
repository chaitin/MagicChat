use super::*;
use std::fmt::Write;

#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) enum Execution {
    #[default]
    BeforeEffect,
    SingleHttp,
    Rejected,
    Uncertain,
}

impl Execution {
    fn evidence(self) -> &'static str {
        match self {
            Self::BeforeEffect => "not_started",
            Self::Rejected => "rejected",
            Self::SingleHttp | Self::Uncertain => "unknown",
        }
    }
}

pub(crate) fn push_encoded(path: &mut String, raw: &str) {
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            path.push(char::from(b))
        } else {
            write!(path, "%{b:02X}").unwrap()
        }
    }
}

// JSON 进入 JS 前明确拒绝无法精确表示的整数，不静默舍入 Seq / Version。
pub(crate) fn validate_numbers(v: &Value) -> Result<()> {
    match v {
        Value::Number(n) if n.is_i64() || n.is_u64() => {
            if n.as_i64()
                .is_none_or(|v| v.unsigned_abs() > 9_007_199_254_740_991)
            {
                return Err("unsafe_integer".into());
            }
        }
        Value::Array(list) => {
            for item in list {
                validate_numbers(item)?
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                validate_numbers(item)?
            }
        }
        _ => {}
    }
    Ok(())
}

impl Client {
    pub(crate) fn accept(&self, mut input: Value) {
        self.now
            .set(input["now"].as_i64().unwrap_or(self.now.get()));
        let key = input["id"].as_u64().unwrap_or(0);
        match input["t"].as_str() {
            Some("socket" | "disconnect" | "transfer") if self.migration.get() => {}
            Some("meeting_media") => {
                let c = self.at(HIGH);
                self.spawn(async move {
                    let _ = c.call_media_event(&input["value"]).await;
                });
            }
            Some("transfer") => self.file_progress(&input["value"]),
            Some("socket") => {
                if let Err(code) = self.frame(input["value"].as_str().unwrap_or("")) {
                    self.emit("sync.failed", json!({"code":code}));
                }
            }
            Some("disconnect")
                if matches!(
                    input["error"].as_str(),
                    Some("unauthorized" | "account_mismatch")
                ) =>
            {
                self.expire()
            }
            Some("disconnect") => self.disconnected(),
            Some("done") => {
                let waiter = self.pending.borrow_mut().remove(&key);
                if let Some(tx) = waiter {
                    let result = match input["error"].as_str() {
                        Some(code) => Err(code.to_owned()),
                        None => Ok(input["value"].take()),
                    };
                    let _ = tx.send(result);
                }
            }
            Some("cancel") => {
                self.active.borrow_mut().remove(&key);
            }
            Some("call") => {
                if self.active.borrow().len() >= 2048 {
                    self.output.borrow_mut().push(
                        json!({"t":"reply","id":key,"error":"busy","execution":"not_started"}),
                    );
                    return;
                }
                self.active.borrow_mut().insert(key);
                let c = self.clone();
                self.spawn(async move {
                    let op = input["op"].as_str().unwrap_or("");
                    let priority = match input["priority"].as_str() {
                        Some("high") => HIGH,
                        Some("low") => LOW,
                        Some("normal") => NORMAL,
                        _ if matches!(
                            op,
                            "messages.send" | "messages.sendAttachment" | "messages.revoke"
                        ) =>
                        {
                            HIGH
                        }
                        _ => NORMAL,
                    };
                    let command = c.at(priority);
                    let result = match validate_numbers(&input["args"]) {
                        Ok(()) => command.call(op, input["args"].clone(), priority, key).await,
                        Err(e) => Err(e),
                    };
                    if c.active.borrow_mut().remove(&key) {
                        let reply = match result {
                            Ok(value) => {
                                let mut reply = json!({"t":"reply","id":key});
                                reply["value"] = value;
                                reply
                            }
                            Err(error) => json!({
                                "t":"reply", "id":key, "error":error,
                                "execution":command.execution.get().evidence()
                            }),
                        };
                        c.output.borrow_mut().push(reply);
                    }
                });
            }
            _ => {}
        }
    }
    async fn effect(&self, op: &str, args: Value) -> Result {
        if self.migration.get() && !migration::effect(op, &args) {
            return Err("migration_restricted".into());
        }
        // 分配标识、等待和只读查询不构成写入。一次写库、文件操作或多次 HTTP
        // 后，后续错误不足以证明整个操作被拒绝，不能建议从头重放。
        match op {
            "uuid" | "delay" => {}
            "db" if args["write"] == false => {}
            "http" if self.execution.get() == Execution::BeforeEffect => {
                self.execution.set(Execution::SingleHttp);
            }
            _ => self.execution.set(Execution::Uncertain),
        }
        let key = self.next_id.get() + 1;
        self.next_id.set(key);
        let (tx, rx) = oneshot::channel();
        self.pending.borrow_mut().insert(key, tx);
        let mut frame = json!({"t":"io","id":key,"op":op});
        frame["args"] = args;
        self.output.borrow_mut().push(frame);
        rx.await.map_err(|_| "closed".to_owned())?
    }
    pub(crate) async fn io(&self, op: &str, args: Value) -> Result {
        self.effect(op, args).await
    }
    pub(crate) async fn http(&self, method: &str, path: &str, body: Value, p: usize) -> Result {
        self.http_request(json!({"method":method,"path":path,"body":body}), p, None)
            .await
    }
    pub(crate) async fn http_request(
        &self,
        request: Value,
        p: usize,
        send: Option<(&str, u64, i64)>,
    ) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        let raw_response = request["raw_response"] == true;
        let ticket = self.queue.borrow_mut().enter(p)?;
        ticket.await.map_err(|_| "closed".to_string())?;
        let response = async {
            if !self.online.get() {
                return Err("offline".into());
            }
            // 暂存和上传并发许可之外，等待 HTTP 槽位时也可能失权。
            if let Some((cid, generation, local)) = send {
                self.check_send_access(cid, generation)?;
                // 排队等上传或 HTTP 槽位时，原消息也可能已经被同步确认。
                if !self.outbox.awaiting_ack.borrow().contains_key(&local) {
                    return Err("cancelled".into());
                }
            }
            self.effect("http", request).await
        }
        .await;
        self.queue.borrow_mut().leave(p);
        if matches!(
            response.as_ref().err().map(String::as_str),
            Some("unauthorized" | "account_mismatch")
        ) {
            self.expire();
        }
        let raw = response?;
        if !self.ready.get() {
            return Err("closed".into());
        }
        if raw_response {
            let value: Value = serde_json::from_str(raw.as_str().ok_or("bad_response")?).map_err(|_| "bad_response")?;
            validate_numbers(&value)?;
            Ok(value)
        } else {
            self.response_data(raw)
        }
    }

    pub(crate) fn response_data(&self, raw: Value) -> Result {
        let mut envelope: Value = serde_json::from_str(raw.as_str().ok_or("bad_response")?)
            .map_err(|_| "bad_response")?;
        if envelope["success"] != true {
            let code = envelope["error"]["code"].as_str().unwrap_or("bad_response");
            if envelope["success"] == false
                && self.execution.get() == Execution::SingleHttp
                && (code.starts_with("invalid_")
                    || matches!(
                        code,
                        "forbidden"
                            | "access_denied"
                            | "not_found"
                            | "conversation_unavailable"
                            | "message_unavailable"
                            | "attachment_unavailable"
                            | "rate_limited"
                            | "nickname_editing_disabled"
                            | "request_too_large"
                            | "sticker_limit_reached"
                    ))
            {
                self.execution.set(Execution::Rejected);
            }
            return Err(code.to_owned());
        }
        if !envelope["data"].is_object() {
            return Err("bad_response".into());
        }
        validate_numbers(&envelope["data"])?;
        Ok(envelope["data"].take())
    }
}
