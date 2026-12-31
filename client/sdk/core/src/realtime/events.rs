use super::*;
use crate::conversations::reads;
impl Client {
    pub(crate) fn frame(&self, raw: &str) -> Result<()> {
        if !self.ready.get() || !self.online.get() {
            return Ok(());
        }
        let frame: Value = serde_json::from_str(raw).map_err(|_| "bad_frame")?;
        runtime::validate_numbers(&frame)?;
        if frame["v"] == 2 && frame["kind"] == "response" {
            self.status_response(&frame);
            return Ok(());
        }
        if frame["v"] != 2 || frame["kind"] != "event" {
            return Ok(());
        }
        let data = &frame["payload"];
        match frame["stream"].as_str() {
            _ if frame["event"] == "contact.directory.updated" && data["scope"] == "apps" => {
                if let Ok(uid) = contacts::Id::read(&data["app_id"]) {
                    self.invalidate_access("apps", uid);
                }
            }
            _ if frame["event"] == "conversation.removed" && data["access_revoked"] == true => {
                let gid = id(data, "conversation_id")?;
                self.invalidate_access("groups", contacts::Id::parse(&gid)?);
            }
            Some("system") if frame["event"] == "system.ready" => {
                if !self.live.connected.replace(true) {
                    self.live
                        .connection_id
                        .set(self.live.connection_id.get() + 1);
                    if self.live.failures.get() > 0 {
                        self.profiles.borrow_mut().mark_for_validation();
                    }
                    self.live.failures.set(0);
                    self.emit("connection.changed", json!("ready"));
                    self.device_connection();
                    self.resync();
                }
            }
            Some("ephemeral") if frame["event"] == "conversation.status" => {
                self.receive_status(&frame)?
            }
            Some("ephemeral") if frame["event"] == "user.presence.updated" => {
                let uid = id(data, "user_id")?;
                if !data["online"].is_boolean() {
                    return Err("bad_presence".into());
                }
                self.presence_event("users", contacts::Id::parse(&uid)?, data);
            }
            Some("entity") if data["version"].is_number() => {
                let kind = text(data, "type")?;
                let uid = id(data, "id")?;
                self.observe_version(&kind, uid, seq(&data["version"])?);
                self.emit("profiles.invalidated", data.clone());
            }
            Some("message") if frame["event"] == "message.created" => {
                let cid = id(&frame, "conversation_id")?;
                let row = data["message"].clone();
                if row["seq"] != frame["seq"] || id(&row, "conversation_id")? != cid {
                    return Err("bad_message".into());
                }
                self.clear_status(&cid, Some(&row["sender"]));
                let c = self.clone();
                let generation = self.conversations.borrow().generation;
                let connection = self.live.connection_id.get();
                let mut quiet = !self.live.connected.get()
                    || data["notification_muted"] == true
                    || self.live.notifications_disabled.get();
                self.spawn(async move {
                    let result = async {
                        // 隐藏仅持续到服务端记录的序号。首条消息可能使会话重新可见，
                        // 但不能仅凭消息推断另一设备是否已读、重新隐藏或开启免打扰。
                        let needs_state = |silent: bool| {
                            c.conversations.borrow().data.get(&cid).is_none_or(|v| {
                                !silent
                                    && v["hidden"] == true
                                    && row["seq"].as_i64() > Some(reads::effective(v))
                            })
                        };
                        if needs_state(quiet) {
                            let _sync = c.sync_lock.lock().await;
                            if c.conversations.borrow().generation != generation {
                                return Ok(false);
                            }
                            if needs_state(quiet) {
                                if let Err(code) =
                                    c.states(std::slice::from_ref(&cid), NORMAL).await
                                {
                                    // 旧会话仍可接收消息，校准失败只抑制提醒。未知会话不能绕过授权。
                                    if c.state(&cid).is_err() {
                                        return Err(code);
                                    }
                                    quiet = true;
                                    c.emit(
                                        "sync.failed",
                                        json!({"conversationId":cid,"code":code}),
                                    );
                                }
                            }
                            if c.state(&cid).is_err() {
                                return Ok(false);
                            }
                        }
                        let inserted = c
                            .commit_page(&cid, std::slice::from_ref(&row), None, vec![], generation)
                            .await?;
                        if inserted && !quiet && c.live.connection_id.get() == connection {
                            c.notify_incoming(&cid, &row);
                        }
                        Ok::<_, String>(true)
                    }
                    .await;
                    if let Err(code) = &result {
                        c.emit("sync.failed", json!({"code":code}));
                    }
                    if c.online.get() && result != Ok(false) {
                        c.dirty(cid);
                    }
                });
            }
            // These streams also carry application notifications. Only known IM
            // events trigger synchronization; all others cross the opaque boundary.
            Some("conversation_event" | "personal_state")
                if matches!(
                    frame["event"].as_str(),
                    Some(
                        "message.updated"
                            | "message.revoked"
                            | "message.reactions_updated"
                            | "message.choice_updated"
                            | "message.ui_choice_updated"
                            | "conversation.member_mentioned"
                            | "conversation.member_choice_received"
                            | "conversation.mute_updated"
                            | "conversation.pin_updated"
                            | "conversation.read_updated"
                            | "conversation.removed"
                            | "conversation.restored"
                            | "topic.created"
                            | "topic.participated"
                            | "topic.archived"
                            | "topic.closed"
                            | "contact.directory.updated"
                    )
                ) =>
            {
                if let Ok(cid) =
                    id(&frame, "conversation_id").or_else(|_| id(data, "conversation_id"))
                {
                    self.dirty(cid);
                }
            }
            _ => {
                if let Some(name) = frame["event"].as_str() {
                    self.emit("application.event", json!({"event":name,"payload":data}));
                }
            }
        }
        Ok(())
    }
}
