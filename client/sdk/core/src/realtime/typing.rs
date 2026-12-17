use super::*;

const TTL: i64 = 5000;
const INTERVAL: i64 = 3000;
struct Pending {
    id: String,
    result: oneshot::Sender<Result<()>>,
}
#[derive(Default)]
pub(super) struct Typing {
    serial: Cell<u64>,
    outgoing: RefCell<Option<(String, String)>>,
    pending: RefCell<Option<Pending>>,
    received: RefCell<HashMap<String, Value>>,
}
impl Client {
    pub(crate) fn stop_typing(&self, cid: Option<&str>) {
        let t = &self.live.typing;
        if cid.is_some() && t.outgoing.borrow().as_ref().map(|(id, _)| id.as_str()) != cid {
            return;
        }
        t.serial.set(t.serial.get() + 1);
        t.outgoing.take();
        if let Some(pending) = t.pending.take() {
            let _ = pending.result.send(Err("cancelled".into()));
        }
    }
    pub(super) fn reset_typing(&self) {
        self.stop_typing(None);
        for cid in self.live.typing.received.take().keys() {
            self.emit(
                "typing.changed",
                json!({"conversationId":cid,"status":null}),
            );
        }
    }
    pub(super) fn status_response(&self, frame: &Value) {
        let pending = &self.live.typing.pending;
        if pending
            .borrow()
            .as_ref()
            .is_some_and(|p| frame["reply_to"] == p.id)
        {
            let reply = pending.take().unwrap();
            let result = if frame["ok"] == true {
                Ok(())
            } else {
                Err(frame["error"]["code"]
                    .as_str()
                    .unwrap_or("realtime_request")
                    .to_owned())
            };
            let _ = reply.result.send(result);
        }
    }
    fn typing_allowed(&self, cid: &str) -> Result<()> {
        if !self.live.connected.get()
            || !self.online.get()
            || self.live.device.foreground.get() == Some(false)
        {
            return Err("realtime_unavailable".into());
        }
        let state = self.state(cid)?;
        if !matches!(state["type"].as_str(), Some("direct" | "app")) || state["can_send"] == false {
            return Err("unsupported_conversation_status".into());
        }
        Ok(())
    }
    async fn send_typing(&self, cid: &str, status: &str) -> Result<()> {
        self.typing_allowed(cid)?;
        let key = format!(
            "typing-{}-{}",
            self.live.typing.serial.get(),
            self.next_id.get() + 1
        );
        let wire = json!({"v":2,"id":key,"kind":"request","method":"conversation.status","payload":{"conversation_id":cid,"status":status}});
        let (tx, rx) = oneshot::channel();
        self.live.typing.pending.replace(Some(Pending {
            id: key.clone(),
            result: tx,
        }));
        let c = self.clone();
        let timeout = self.clone();
        let deadline_key = key.clone();
        self.spawn(async move {
            let _ = timeout.io("delay", json!(INTERVAL)).await;
            timeout.status_response(
                &json!({"reply_to":deadline_key,"ok":false,"error":{"code":"timeout"}}),
            );
        });
        self.spawn(async move {
            if c.live
                .typing
                .pending
                .borrow()
                .as_ref()
                .is_none_or(|job| job.id != key)
            {
                return;
            }
            if c.io("socket_send", json!(wire.to_string())).await.is_err() {
                c.status_response(
                    &json!({"reply_to":key,"ok":false,"error":{"code":"realtime_unavailable"}}),
                );
            }
        });
        rx.await.map_err(|_| "closed")?
    }
    pub(crate) async fn typing(&self, op: &str, a: &Value) -> Result {
        let cid = id(a, "conversationId")?;
        let t = &self.live.typing;
        match op {
            "typing.get" => {
                return Ok(t
                    .received
                    .borrow()
                    .get(&cid)
                    .filter(|v| v["expiresAt"].as_i64() > Some(self.now.get()))
                    .cloned()
                    .unwrap_or(Value::Null))
            }
            "typing.stop" => {
                self.stop_typing(Some(&cid));
                return Ok(Value::Null);
            }
            "typing.start" => self.typing_allowed(&cid)?,
            _ => return Err("unknown_method".into()),
        }
        let status = a["status"]
            .as_str()
            .map(str::trim)
            .filter(|s| (1..=32).contains(&s.chars().count()))
            .ok_or("invalid_status")?
            .to_owned();
        if t.outgoing
            .borrow()
            .as_ref()
            .is_some_and(|(id, previous)| id == &cid && previous == &status)
        {
            if t.pending.borrow().is_some() {
                return Err("busy".into());
            }
            return Ok(Value::Null);
        }
        self.stop_typing(None);
        let serial = t.serial.get();
        t.outgoing.replace(Some((cid.clone(), status.clone())));
        let mut sent_at = self.now.get();
        if let Err(code) = self.send_typing(&cid, &status).await {
            if t.serial.get() == serial {
                self.stop_typing(None)
            }
            return Err(code);
        }
        let c = self.clone();
        self.spawn(async move {
            while c.live.typing.serial.get() == serial {
                let delay = (sent_at + INTERVAL - c.now.get()).clamp(0, INTERVAL);
                if c.io("delay", json!(delay)).await.is_err()
                    || c.live.typing.serial.get() != serial
                {
                    break;
                }
                sent_at = c.now.get();
                if let Err(code) = c.send_typing(&cid, &status).await {
                    if c.live.typing.serial.get() == serial {
                        c.stop_typing(None);
                        c.emit("typing.failed", json!({"conversationId":cid,"code":code}));
                    }
                    break;
                }
            }
        });
        Ok(Value::Null)
    }
    pub(crate) fn clear_status(&self, cid: &str, sender: Option<&Value>) {
        let mut items = self.live.typing.received.borrow_mut();
        if let Some(s) = sender {
            if !items
                .get(cid)
                .is_some_and(|v| v["sender"]["type"] == s["type"] && v["sender"]["id"] == s["id"])
            {
                return;
            }
        }
        if items.remove(cid).is_some() {
            self.emit(
                "typing.changed",
                json!({"conversationId":cid,"status":null}),
            );
        }
    }
    pub(super) fn receive_status(&self, frame: &Value) -> Result<()> {
        if !self.live.connected.get() {
            return Ok(());
        }
        let data = &frame["payload"];
        let cid = id(data, "conversation_id")?;
        let Ok(state) = self.state(&cid) else {
            return Ok(());
        };
        let expected = match state["type"].as_str() {
            Some("direct") => "user",
            Some("app") => "app",
            _ => return Ok(()),
        };
        let sender = id(&data["sender"], "id")?;
        let status = data["status"].as_str().unwrap_or_default().trim();
        if frame.get("conversation_id").is_some_and(|id| id != &cid)
            || data["sender"]["type"] != expected
            || (expected == "user" && sender == *self.account.borrow())
            || state["entity"]["id"].as_str().is_some_and(|v| v != sender)
            || status.is_empty()
            || status.chars().count() > 32
        {
            return Ok(());
        }
        let value = json!({"conversationId":cid,"sender":{"id":sender,"type":expected},"status":status,"expiresAt":self.now.get()+TTL});
        let start = self
            .live
            .typing
            .received
            .borrow_mut()
            .insert(cid.clone(), value.clone())
            .is_none();
        self.emit("typing.changed", value);
        // 一个会话最多一个活动过期循环；续报只更新截止时间。
        if start {
            let c = self.clone();
            self.spawn(async move {
                loop {
                    let deadline = c
                        .live
                        .typing
                        .received
                        .borrow()
                        .get(&cid)
                        .and_then(|v| v["expiresAt"].as_i64());
                    let Some(end) = deadline else { break };
                    if end <= c.now.get() {
                        c.clear_status(&cid, None);
                        break;
                    }
                    if c.io("delay", json!((end - c.now.get()).min(TTL)))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            });
        }
        Ok(())
    }
}
