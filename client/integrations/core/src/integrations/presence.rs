//! Read-only browser-session presence. Core owns pagination, refresh and staleness.
use super::*;

#[derive(Default)]
pub(super) struct Presence {
    watching: Cell<bool>,
    epoch: Cell<u64>,
    revision: Cell<u64>,
    refreshing: Cell<bool>,
    refresh: Mutex<()>,
    value: RefCell<Value>,
    confirmed: Cell<Option<i64>>,
    configuration: RefCell<Value>,
}

impl Client {
    fn update_browser_presence_configuration(&self) {
        let presence = &self.integrations.presence;
        let config = self.integrations.snapshot.borrow()["meetings"].clone();
        if !config.is_null() && *presence.configuration.borrow() != config {
            presence.revision.set(presence.revision.get() + 1);
            *presence.configuration.borrow_mut() = config;
            presence.confirmed.set(None);
            self.publish_browser_presence(Value::Null);
        }
    }

    pub(super) fn browser_presence_configuration_changed(&self) {
        self.update_browser_presence_configuration();
        if self.integrations.presence.watching.get() {
            let c = self.clone();
            self.spawn(async move {
                let _ = c.refresh_browser_presence().await;
            });
        }
    }

    fn publish_browser_presence(&self, value: Value) {
        let presence = &self.integrations.presence;
        if *presence.value.borrow() != value {
            *presence.value.borrow_mut() = value.clone();
            self.emit("meeting.presence", value);
        }
    }

    fn expire_browser_presence(&self) {
        if self
            .integrations
            .presence
            .confirmed
            .get()
            .is_some_and(|at| self.now.get() - at >= 30000)
        {
            self.publish_browser_presence(Value::Null);
        }
    }

    pub(super) async fn refresh_browser_presence(&self) -> Result {
        let presence = &self.integrations.presence;
        let _lock = presence.refresh.lock().await;
        self.expire_browser_presence();
        if !self.integrations.foreground.get() || !presence.watching.get() {
            return Ok(presence.value.borrow().clone());
        }
        self.update_browser_presence_configuration();
        let config = presence.configuration.borrow().clone();
        if config["enabled"] != true {
            self.publish_browser_presence(Value::Null);
            return Ok(Value::Null);
        }
        let epoch = presence.epoch.get();
        let revision = presence.revision.get();
        let account_epoch = self.integrations.epoch.get();
        let mut offset = 0;
        let mut found = Value::Null;
        loop {
            let path = format!("/api/v1/meetings/active?offset={offset}");
            let response = self
                .io(
                    "integration",
                    json!({
                        "action":"browser", "method":"GET", "path":path,
                        "url":format!("{}{}", text(&config,"url")?, path),
                        "body":{"configuration":config}
                    }),
                )
                .await;
            if epoch != presence.epoch.get()
                || account_epoch != self.integrations.epoch.get()
                || !self.ready.get()
                || !presence.watching.get()
            {
                return Err("closed".into());
            }
            if presence.revision.get() != revision {
                return Err("stale_configuration".into());
            }
            if !self.integrations.foreground.get() {
                return Ok(presence.value.borrow().clone());
            }
            let response = match response {
                Ok(value) => value,
                Err(error) => {
                    self.expire_browser_presence();
                    return Err(error);
                }
            };
            for session in array(&response["sessions"])? {
                let sid = id(session, "id")?;
                if session["status"] == "ended"
                    || session["status"] == "preparing"
                    || !session["ended_at"].is_null()
                    || session["lease"]["session_id"] != sid
                {
                    continue;
                }
                let Some(connection) = session["lease"]["connection_id"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                else {
                    continue;
                };
                if array(&session["connections"])?.iter().any(|c| {
                    c["id"] == connection
                        && c["status"] != "left"
                        && c["connection_phase"] != "left"
                }) {
                    let mode = text(session, "media_mode")?;
                    if !matches!(mode.as_str(), "audio" | "video") {
                        return Err("bad_response".into());
                    }
                    found = json!({"id":sid,"media_mode":mode});
                    break;
                }
            }
            if !found.is_null() || response["next_offset"].is_null() {
                break;
            }
            let next = seq(&response["next_offset"])?;
            if next <= offset || next > 1_000_000 {
                return Err("bad_response".into());
            }
            offset = next;
        }
        presence.confirmed.set(Some(self.now.get()));
        self.publish_browser_presence(found.clone());
        Ok(found)
    }

    pub(super) async fn browser_presence_call(&self, op: &str) -> Result {
        let presence = &self.integrations.presence;
        match op {
            "watch" => {
                if !presence.watching.replace(true) {
                    let c = self.clone();
                    let epoch = presence.epoch.get();
                    self.spawn(async move {
                        loop {
                            if !c.ready.get()
                                || !c.integrations.presence.watching.get()
                                || c.integrations.presence.epoch.get() != epoch
                            {
                                break;
                            }
                            c.expire_browser_presence();
                            if !c.integrations.presence.refreshing.replace(true) {
                                let work = c.clone();
                                c.spawn(async move {
                                    let _ = work.refresh_browser_presence().await;
                                    work.integrations.presence.refreshing.set(false);
                                });
                            }
                            if c.io("delay", json!(5000)).await.is_err() {
                                break;
                            }
                        }
                    });
                }
                Ok(presence.value.borrow().clone())
            }
            "refresh" => self.refresh_browser_presence().await,
            "stop" => {
                presence.watching.set(false);
                presence.epoch.set(presence.epoch.get() + 1);
                presence.confirmed.set(None);
                *presence.configuration.borrow_mut() = Value::Null;
                self.publish_browser_presence(Value::Null);
                Ok(Value::Null)
            }
            _ => Err("unknown_command".into()),
        }
    }
}
