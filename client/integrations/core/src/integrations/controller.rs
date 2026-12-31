//! Native call orchestration. Hosts execute media effects; they never decide
//! whether to accept, retry, replace a connection, or advance a call deadline.
use super::*;
use crate::time::instant;

#[derive(Clone)]
struct Attempt {
    connection: String,
    deadline: Option<i64>,
    ready: bool,
}
#[derive(Clone)]
struct Recovery {
    deadline: i64,
    replace: bool,
}
#[derive(Clone)]
struct Acceptance {
    session: String,
    path: String,
    deadline: i64,
}
#[derive(Clone)]
struct Takeover {
    session: String,
    room: Value,
    connection: Value,
}

pub(super) struct Controller {
    value: RefCell<Value>,
    running: Cell<bool>,
    epoch: Cell<u64>,
    operation: Cell<u64>,
    muting: Cell<bool>,
    timer: Cell<u64>,
    refreshing: Mutex<()>,
    refresh_requested: Cell<bool>,
    capabilities: Cell<bool>,
    foreground: Cell<bool>,
    connection: RefCell<Option<String>>,
    attempt: RefCell<Option<Attempt>>,
    recovery: RefCell<Option<Recovery>>,
    acceptance: RefCell<Option<Acceptance>>,
    accepting: Mutex<()>,
    takeover: RefCell<Option<Takeover>>,
    history: RefCell<Option<(String, String)>>,
    joining: Cell<bool>,
    connecting: Cell<bool>,
    connect_id: Cell<u64>,
    retry_at: Cell<i64>,
    failures: Cell<u32>,
    offset: Cell<i64>,
    recovery_at: Cell<Option<i64>>,
    configured: RefCell<String>,
    configuration: RefCell<Value>,
    configuration_dirty: Cell<bool>,
    observed_mute: RefCell<Option<(String, u64)>>,
    join_context: RefCell<Option<(String, String)>>,
}
impl Default for Controller {
    fn default() -> Self {
        Self {
            value: RefCell::new(
                json!({"recovering":false,"mediaActive":false,"preferences":null,"enabled":false,"creationEnabled":false,"sessions":[],"selected":null,"busy":false,"leaving":false,"error":"","syncError":"","microphone":false,"camera":false,"screen":false,"moduleEnabled":false,"origin":"","joining":false,"serverOffset":0}),
            ),
            running: Cell::new(false),
            epoch: Cell::new(0),
            operation: Cell::new(0),
            muting: Cell::new(false),
            timer: Cell::new(0),
            refreshing: Mutex::new(()),
            refresh_requested: Cell::new(false),
            capabilities: Cell::new(false),
            foreground: Cell::new(true),
            connection: RefCell::new(None),
            attempt: RefCell::new(None),
            recovery: RefCell::new(None),
            acceptance: RefCell::new(None),
            accepting: Mutex::new(()),
            takeover: RefCell::new(None),
            history: RefCell::new(None),
            joining: Cell::new(false),
            connecting: Cell::new(false),
            connect_id: Cell::new(0),
            retry_at: Cell::new(0),
            failures: Cell::new(0),
            offset: Cell::new(0),
            recovery_at: Cell::new(None),
            configured: RefCell::new(String::new()),
            configuration: RefCell::new(Value::Null),
            configuration_dirty: Cell::new(true),
            observed_mute: RefCell::new(None),
            join_context: RefCell::new(None),
        }
    }
}
fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn list(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}
fn matches_actor(v: &Value, id: &str) -> bool {
    v.get("participant_id")
        .or_else(|| v.get("principal_id"))
        .or_else(|| v.get("user_id"))
        .and_then(Value::as_str)
        == Some(id)
        || (v["kind"] != "guest" && v["user_id"] == id)
}
fn actions(v: &Value, action: &str) -> bool {
    list(&v["allowed_actions"]).iter().any(|a| a == action)
}
fn participant(v: &Value, id: &str) -> Value {
    list(&v["participants"])
        .into_iter()
        .find(|p| matches_actor(p, id))
        .unwrap_or(Value::Null)
}
fn reason(code: &str) -> &str {
    code.rsplit(':').next().unwrap_or(code)
}

impl Client {
    fn controller(&self) -> &Controller {
        &self.integrations.controller
    }
    fn call_value(&self) -> Value {
        self.controller().value.borrow().clone()
    }
    fn selected(&self) -> Value {
        self.controller().value.borrow()["selected"].clone()
    }
    fn call_current(&self, epoch: u64) -> bool {
        self.ready.get()
            && self.controller().running.get()
            && epoch == self.controller().epoch.get()
    }
    fn call_publish(&self, patch: Value) {
        let c = self.controller();
        if !c.running.get() {
            return;
        }
        let mut v = c.value.borrow_mut();
        if let Some(patch) = patch.as_object() {
            for (k, value) in patch {
                v[k] = value.clone();
            }
        }
        v["joining"] = json!(c.joining.get());
        v["serverOffset"] = json!(c.offset.get());
        v["origin"] = json!(self.meeting_origin());
        // Derivations are computed with the authoritative account and server clock.
        let now = self.now.get() + c.offset.get();
        v["incomingIds"] = json!(list(&v["sessions"])
            .iter()
            .filter(|s| s["device_ring_enabled"] != false
                && actions(s, "accept")
                && !matches!(string(s, "status"), "preparing" | "ended")
                && list(&s["invitations"])
                    .iter()
                    .any(|i| i["status"] == "pending"
                        && instant(&i["expires_at"]).is_some_and(|t| t > now)))
            .map(|s| s["id"].clone())
            .collect::<Vec<_>>());
        let selected = v["selected"].clone();
        let p = participant(&selected, &self.account.borrow());
        v["microphoneRequest"] = if selected["connection"]["connection_phase"] == "connected"
            && c.connection.borrow().as_deref() == selected["connection"]["id"].as_str()
            && v["recovering"] != true
            && p["removed"] != true
            && p["audio_blocked"] != true
            && p["microphone_blocked"] != true
            && p["microphone_request_id"].is_string()
            && instant(&p["microphone_request_expires_at"]).is_some_and(|t| t > now)
        {
            p
        } else {
            Value::Null
        };
        let snapshot = v.clone();
        drop(v);
        self.emit("meeting.state", snapshot);
    }
    fn call_attention(&self) {
        self.emit("meeting.attention", Value::Null);
    }
    async fn call_request(&self, path: &str, method: &str, body: Value) -> Result {
        self.native_meeting_call(
            "integrations.meetings.request",
            &json!({"path":path,"method":method,"body":body}),
        )
        .await
    }
    async fn call_read(&self, path: &str) -> Result {
        self.call_request(path, "GET", Value::Null).await
    }
    async fn call_write(&self, path: &str, method: &str, body: Value) -> Result {
        self.call_request(path, method, body).await
    }
    async fn call_media(&self, op: &str, args: Value) -> Result {
        self.io(
            "meeting_media",
            json!({"op":op,"args":args,"epoch":self.controller().epoch.get()}),
        )
        .await
    }
    fn local_deadline(&self, value: &Value) -> Option<i64> {
        instant(value).map(|n| n - self.controller().offset.get())
    }
    fn joining_connection(&self, session: &Value) -> Value {
        if let Some(target) = self.controller().takeover.borrow().as_ref() {
            if session["id"] == target.session {
                return list(&session["connections"])
                    .into_iter()
                    .find(|c| c["id"] == target.connection["id"])
                    .unwrap_or_else(|| target.connection.clone());
            }
        }
        session["connection"].clone()
    }
    fn remember_join(&self, s: &Value) {
        *self.controller().history.borrow_mut() = if s["connection"]["connection_phase"] == "left" {
            Some((
                string(s, "id").to_owned(),
                string(&s["connection"], "id").to_owned(),
            ))
        } else {
            None
        };
    }
    async fn prepare_call_join(&self) -> Result<bool> {
        let c = self.controller();
        if c.connection.borrow().is_some()
            || c.connecting.get()
            || c.joining.get()
            || c.acceptance.borrow().is_some()
            || c.recovery.borrow().is_some()
        {
            return Err("call_active".into());
        }
        let epoch = c.epoch.get();
        self.call_media("permissions", json!({"video":false}))
            .await?;
        Ok(self.call_current(epoch))
    }
    async fn call_drop_media(&self, preserve: bool) -> Result<()> {
        let c = self.controller();
        let had = c.connection.borrow_mut().take().is_some();
        c.recovery_at.set(None);
        if !preserve {
            *c.join_context.borrow_mut() = None;
            *c.history.borrow_mut() = None;
            *c.takeover.borrow_mut() = None;
            *c.recovery.borrow_mut() = None;
            *c.attempt.borrow_mut() = None;
            c.retry_at.set(0);
            c.failures.set(0);
            self.call_publish(json!({"recovering":false}));
            let s = self.selected();
            self.clear_meeting_pending(&format!("/rtc/sessions/{}/join", string(&s, "id")));
        }
        c.epoch.set(c.epoch.get() + 1);
        // Invalidate capture ownership before waiting for a platform picker or HTTP.
        self.call_publish(
            json!({"mediaActive":false,"microphone":false,"camera":false,"screen":false}),
        );
        if had {
            self.call_media("disconnect", Value::Null).await?;
        }
        Ok(())
    }
    fn call_deadline(&self) -> Option<i64> {
        let c = self.controller();
        let s = self.selected();
        let connection = self.joining_connection(&s);
        let phase = self.local_deadline(&connection["phase_deadline"]);
        if let Some(attempt) = c.attempt.borrow_mut().as_mut() {
            if let Some(t) = phase {
                attempt.deadline = Some(attempt.deadline.unwrap_or(t).min(t));
            }
        }
        if let Some(recovery) = c.recovery.borrow_mut().as_mut() {
            for t in [phase, self.local_deadline(&connection["recovery_deadline"])]
                .into_iter()
                .flatten()
            {
                recovery.deadline = recovery.deadline.min(t);
            }
        }
        let attempt = c.attempt.borrow().as_ref().and_then(|a| a.deadline);
        let recovery = c.recovery.borrow().as_ref().map(|r| r.deadline);
        attempt.into_iter().chain(recovery).min()
    }
    fn call_schedule(&self) {
        let c = self.controller();
        let token = c.timer.get() + 1;
        c.timer.set(token);
        if !c.running.get() {
            return;
        }
        let v = self.call_value();
        if v["enabled"] != true && c.capabilities.get() {
            return;
        }
        if !c.foreground.get()
            && c.connection.borrow().is_none()
            && !c.joining.get()
            && c.acceptance.borrow().is_none()
            && c.recovery.borrow().is_none()
        {
            return;
        }
        let mut delay = if c.joining.get()
            || c.acceptance.borrow().is_some()
            || c.recovery.borrow().is_some()
            || matches!(
                string(&v["selected"]["connection"], "connection_phase"),
                "joining" | "activating" | "recovering"
            ) {
            1000
        } else {
            10000
        };
        for deadline in [self.call_deadline(), c.recovery_at.get()]
            .into_iter()
            .flatten()
        {
            delay = delay.min((deadline - self.now.get()).max(0));
        }
        // Wake at invitation expiry even if the regular poll is further away.
        for s in list(&v["sessions"]) {
            for i in list(&s["invitations"]) {
                if i["status"] == "pending" {
                    if let Some(t) = self.local_deadline(&i["expires_at"]) {
                        if t > self.now.get() {
                            delay = delay.min(t - self.now.get());
                        }
                    }
                }
            }
        }
        let client = self.clone();
        self.spawn(async move {
            if client.io("delay", json!(delay.max(1))).await.is_err() {
                return;
            }
            if !client.controller().running.get() || client.controller().timer.get() != token {
                return;
            }
            let _ = client.call_tick().await;
        });
    }
    async fn call_tick(&self) -> Result<()> {
        let c = self.controller();
        if self.call_deadline().is_some_and(|t| t <= self.now.get()) {
            c.joining.set(false);
            self.call_attention();
            self.call_publish(json!({"error":"call_deadline","recovering":false}));
            self.call_drop_media(false).await?;
        } else if c.recovery_at.get().is_some_and(|t| t <= self.now.get()) {
            c.recovery_at.set(None);
            self.begin_call_recovery(true);
            self.call_drop_media(true).await?;
        }
        self.refresh_call().await
    }
    pub(crate) fn invalidate_call(&self) {
        if !self.controller().running.get() {
            return;
        }
        self.controller().refresh_requested.set(true);
        if self.controller().refreshing.try_lock().is_none() {
            return;
        }
        let c = self.clone();
        self.spawn(async move {
            let _ = c.refresh_call().await;
        });
    }
    pub(crate) fn invalidate_call_configuration(&self) {
        self.controller().configuration_dirty.set(true);
        self.invalidate_call();
    }
    async fn configure_call(&self) -> Result<()> {
        let c = self.controller();
        let launch = if c.configuration_dirty.get() {
            let epoch = c.epoch.get();
            let raw = self
                .integration_request("GET", "/rtc/launch", Value::Null, false)
                .await?;
            if !self.call_current(epoch) {
                return Err("closed".into());
            }
            let launch = parse_launch(&raw)?;
            *c.configuration.borrow_mut() = launch.clone();
            c.configuration_dirty.set(false);
            launch
        } else {
            c.configuration.borrow().clone()
        };
        let previous = c.configured.replace(string(&launch, "url").to_owned());
        let s = self.selected();
        let v = self.call_value();
        let idle = v["busy"] != true
            && v["mediaActive"] != true
            && v["recovering"] != true
            && !c.joining.get()
            && (s["connection"].is_null()
                || s["connection"]["connection_phase"] == "left"
                || s["status"] == "ended");
        if idle && launch["enabled"] == true {
            if previous != string(&launch, "url") || v["enabled"] != true {
                c.capabilities.set(false);
            }
            if !self.meeting_origin().is_empty() && self.meeting_origin() != string(&launch, "url")
            {
                self.native_meeting_call("integrations.meetings.close", &json!({}))
                    .await?;
                c.capabilities.set(false);
            }
        }
        self.call_publish(json!({"moduleEnabled":launch["enabled"]==true && (self.meeting_origin().is_empty() || self.meeting_origin()==string(&launch,"url")),"configuredOrigin":launch["url"]}));
        Ok(())
    }
    async fn discover_call(&self) -> Result<()> {
        let c = self.controller();
        let epoch = c.epoch.get();
        let cap = self.call_read("/rtc/capabilities").await?;
        if !self.call_current(epoch) {
            return Ok(());
        }
        c.capabilities.set(true);
        self.call_publish(json!({"enabled":cap.get("available").unwrap_or(&cap["enabled"]),"creationEnabled":cap["enabled"],"guestMeetings":cap["guest_meetings"]==true,"syncError":""}));
        if self.call_value()["enabled"] == true {
            if let Ok(p) = self.call_read("/rtc/preferences").await {
                if self.call_current(epoch) {
                    self.apply_call_preferences(p);
                }
            }
        }
        Ok(())
    }
    fn apply_call_preferences(&self, p: Value) {
        let mut v = self.call_value();
        v["preferences"] = p.clone();
        for s in v["sessions"].as_array_mut().into_iter().flatten() {
            s["device_ring_enabled"] = json!(p["device_ring_enabled"] != false);
        }
        if v["selected"].is_object() {
            v["selected"]["device_ring_enabled"] = json!(p["device_ring_enabled"] != false);
        }
        self.call_publish(v);
    }
    pub(super) async fn refresh_call(&self) -> Result<()> {
        let c = self.controller();
        if !c.running.get() {
            return Ok(());
        }
        let _lock = c.refreshing.lock().await;
        if !c.running.get() {
            return Ok(());
        }
        loop {
            c.refresh_requested.set(false);
            let result = async {
                self.configure_call().await?;
                if !c.capabilities.get() {
                    self.discover_call().await?;
                }
                if c.running.get() && self.call_value()["enabled"] == true {
                    self.sync_call().await?;
                }
                Ok::<(), String>(())
            }
            .await;
            if let Err(code) = result {
                if c.running.get() {
                    if matches!(
                        reason(&code),
                        "forbidden"
                            | "unauthorized"
                            | "authentication_required"
                            | "not_found"
                            | "session_ended"
                    ) {
                        c.joining.set(false);
                        let _ = self.call_drop_media(false).await;
                    }
                    self.call_publish(json!({"syncError":reason(&code)}));
                }
            }
            if !c.running.get() || !c.refresh_requested.get() {
                break;
            }
        }
        self.call_schedule();
        Ok(())
    }
    async fn sync_call(&self) -> Result<()> {
        let c = self.controller();
        let epoch = c.epoch.get();
        let requested = self.now.get();
        let selection = self.selected()["id"].clone();
        let mut all = Vec::new();
        let mut offset = 0;
        loop {
            let page = self
                .call_read(&format!("/rtc/sessions/active?offset={offset}"))
                .await?;
            let sessions = list(&page["sessions"]);
            let count = sessions.len();
            all.extend(sessions);
            let next = page["next_offset"].as_u64().unwrap_or(0);
            if count < 100 || next <= offset {
                break;
            }
            offset = next;
        }
        if !self.call_current(epoch) || self.selected()["id"] != selection {
            return Ok(());
        }
        let mut selected = self.selected();
        if selected.is_object() {
            let id = string(&selected, "id");
            let found = if let Some(s) = all.iter().find(|s| s["id"] == id) {
                Ok(s.clone())
            } else {
                self.call_read(&format!("/rtc/sessions/{id}")).await
            };
            match found {
                Ok(s) => selected = s,
                // A code holder may not read the meeting until admission succeeds.
                // Keep its context and idempotent write across recovery refreshes.
                Err(e)
                    if matches!(reason(&e), "forbidden" | "not_found")
                        && c.joining.get()
                        && c.join_context.borrow().as_ref()
                            .is_some_and(|(id, _)| selected["id"] == *id) => {}
                Err(e) if matches!(reason(&e), "forbidden" | "not_found" | "session_ended") => {
                    selected = Value::Null
                }
                Err(e) => return Err(e),
            }
            if !self.call_current(epoch) || self.selected()["id"] != selection {
                return Ok(());
            }
            let current = self.selected();
            if current["version"].as_i64() > selected["version"].as_i64() && selected.is_object() {
                selected = current;
            }
        }
        if let Some(now) = instant(&selected["server_time"])
            .or_else(|| all.first().and_then(|s| instant(&s["server_time"])))
        {
            c.offset.set(now - self.now.get());
        }
        let connection = self.joining_connection(&selected);
        if selected.is_object() {
            let remaining = |k: &str| {
                instant(&connection[k])
                    .zip(instant(&selected["server_time"]))
                    .map(|(t, s)| requested + t - s)
            };
            if let Some(a) = c.attempt.borrow_mut().as_mut() {
                if let Some(t) = remaining("phase_deadline") {
                    a.deadline = Some(a.deadline.unwrap_or(t).min(t));
                }
            }
            if let Some(r) = c.recovery.borrow_mut().as_mut() {
                for t in [remaining("phase_deadline"), remaining("recovery_deadline")]
                    .into_iter()
                    .flatten()
                {
                    r.deadline = r.deadline.min(t);
                }
            }
        }
        let old_request =
            participant(&self.selected(), &self.account.borrow())["microphone_request_id"].clone();
        let new_request =
            participant(&selected, &self.account.borrow())["microphone_request_id"].clone();
        self.call_publish(json!({"sessions":all,"selected":selected,"syncError":""}));
        if !new_request.is_null() && old_request != new_request && c.connection.borrow().is_some() {
            self.call_attention();
        }
        if c.acceptance.borrow().is_some() {
            let s = list(&self.call_value()["sessions"])
                .into_iter()
                .find(|s| {
                    Some(string(s, "id"))
                        == c.acceptance.borrow().as_ref().map(|a| a.session.as_str())
                })
                .unwrap_or(Value::Null);
            if let Some(a) = c.acceptance.borrow_mut().as_mut() {
                if s["status"] != "ringing" {
                    if let Some((end, server)) =
                        instant(&s["deadline"]).zip(instant(&s["server_time"]))
                    {
                        a.deadline = a.deadline.min(requested + end - server);
                    }
                }
            }
            if s["status"] == "ended"
                || c.acceptance
                    .borrow()
                    .as_ref()
                    .is_some_and(|a| self.now.get() >= a.deadline)
            {
                if let Some(a) = c.acceptance.borrow_mut().take() {
                    self.clear_meeting_pending(&a.path);
                }
                self.call_publish(json!({"error":"acceptance_deadline"}));
            } else {
                self.resolve_call_acceptance().await?;
                if c.acceptance.borrow().is_none() && c.joining.get() {
                    c.refresh_requested.set(true);
                }
            }
            return Ok(());
        }
        if selection.is_string() && selected.is_null() {
            c.joining.set(false);
            self.call_attention();
            self.call_drop_media(false).await?;
            return Ok(());
        }
        if selected["connection"]["superseded_by_other_device"] == true
            && c.takeover.borrow().is_none()
            && (c.connection.borrow().is_some()
                || c.connecting.get()
                || c.joining.get()
                || c.recovery.borrow().is_some())
        {
            c.joining.set(false);
            self.call_drop_media(false).await?;
            return Ok(());
        }
        let history = c.history.borrow().clone();
        let awaiting = c.joining.get()
            && c.attempt.borrow().is_none()
            && c.recovery.borrow().is_none()
            && c.connection.borrow().is_none()
            && history
                .as_ref()
                .is_some_and(|(s, id)| selected["id"] == *s && connection["id"] == *id)
            && actions(&selected, "join");
        let other = list(&selected["connections"]).iter().any(|v| {
            matches_actor(v, &self.account.borrow())
                && v["status"] != "left"
                && v["id"] != selected["connection"]["id"]
        });
        if selected["status"] == "ended"
            || (connection["connection_phase"] == "left"
                && connection["left_reason"] != "superseded"
                && !awaiting)
            || (other
                && (c.connection.borrow().is_some()
                    || c.connecting.get()
                    || c.joining.get()
                    || c.recovery.borrow().is_some()))
            || (selected.is_object()
                && c.recovery.borrow().is_some()
                && !actions(&selected, "join")
                && !actions(&selected, "leave"))
        {
            c.joining.set(false);
            self.call_drop_media(false).await?;
            return Ok(());
        }
        if connection["connection_phase"] == "left" && c.connection.borrow().is_some() {
            self.call_drop_media(c.joining.get()).await?;
        }
        if c.connection.borrow().is_some()
            && selected.is_object()
            && selected["connection"]["id"].as_str() != c.connection.borrow().as_deref()
        {
            self.call_drop_media(true).await?;
        }
        if connection["connection_phase"] == "recovering"
            && c.connection.borrow().as_deref() == connection["id"].as_str()
        {
            self.begin_call_recovery(false);
        }
        if connection["connection_phase"] == "connected"
            && c.connection.borrow().as_deref() == connection["id"].as_str()
        {
            if let Some(a) = c.attempt.borrow_mut().as_mut() {
                if a.connection == string(&connection, "id") && a.ready {
                    a.deadline = None;
                    if !c.recovery.borrow().as_ref().is_some_and(|r| r.replace) {
                        *c.recovery.borrow_mut() = None;
                        c.recovery_at.set(None);
                        c.failures.set(0);
                        c.retry_at.set(0);
                        self.call_publish(json!({"recovering":false,"error":""}));
                    }
                }
            }
        }
        if c.recovery.borrow().as_ref().is_some_and(|r| r.replace)
            && c.connection.borrow().is_some()
        {
            self.call_drop_media(true).await?;
        }
        let p = participant(&selected, &self.account.borrow());
        let mute_version = p["microphone_mute_version"].as_u64().unwrap_or(0);
        let previous_mute = c.observed_mute.borrow().clone();
        let newly_muted = previous_mute
            .as_ref()
            .is_some_and(|(id, version)| selected["id"] == *id && mute_version > *version);
        if newly_muted && self.call_value()["microphone"] == true {
            self.call_media("microphone", json!({"enabled":false}))
                .await?;
            if !self.call_current(epoch) || self.selected()["id"] != selected["id"] {
                return Ok(());
            }
            self.call_publish(
                json!({"microphone":false,"mutedNotice":"你已被主持人静音，可随时重新开启麦克风"}),
            );
        }
        *c.observed_mute.borrow_mut() = if p.is_object() {
            let observed = previous_mute
                .filter(|(id, _)| selected["id"] == *id)
                .map(|(_, version)| version)
                .unwrap_or(0);
            Some((
                string(&selected, "id").to_owned(),
                mute_version.max(observed),
            ))
        } else {
            None
        };
        if c.connection.borrow().is_some() {
            let client = self.clone();
            let allowed = p.is_object()
                && p["removed"] != true
                && p["audio_blocked"] != true
                && selected["media_mode"] == "video";
            self.spawn(async move {
                let _ = client
                    .call_media("screenAudioAllowed", json!({"enabled":allowed}))
                    .await;
            });
        }
        if (p["audio_blocked"] == true || p["microphone_blocked"] == true)
            && self.call_value()["microphone"] == true
        {
            self.call_media("microphone", json!({"enabled":false}))
                .await?;
            self.call_publish(json!({"microphone":false}));
        }
        if connection["connection_phase"] == "connected"
            && c.connection.borrow().as_deref() == connection["id"].as_str()
            && c.recovery.borrow().is_none()
        {
            c.joining.set(false);
            self.call_publish(json!({}));
        }
        if connection["connection_phase"] != "connected"
            && instant(&connection["phase_deadline"])
                .is_some_and(|t| t <= self.now.get() + c.offset.get())
        {
            c.joining.set(false);
            self.call_drop_media(false).await?;
            return Ok(());
        }
        if c.joining.get()
            && self.now.get() >= c.retry_at.get()
            && selected.is_object()
            && !matches!(
                string(&selected, "status"),
                "preparing" | "ringing" | "ended"
            )
        {
            self.join_call_media(&selected).await?;
        }
        Ok(())
    }
    fn begin_call_recovery(&self, replace: bool) {
        let c = self.controller();
        let s = self.selected();
        if !s.is_object() || s["status"] == "ended" {
            return;
        }
        let connection = self.joining_connection(&s);
        let deadline = c
            .attempt
            .borrow()
            .as_ref()
            .and_then(|a| a.deadline)
            .unwrap_or(self.now.get() + 30000)
            .min(
                self.local_deadline(&connection["phase_deadline"])
                    .unwrap_or(i64::MAX),
            );
        let mut value = c.recovery.borrow_mut();
        let r = value.get_or_insert(Recovery { deadline, replace });
        r.replace |= replace;
        if let Some(t) = self.local_deadline(&connection["recovery_deadline"]) {
            r.deadline = r.deadline.min(t);
        }
        let deadline = r.deadline;
        drop(value);
        c.joining.set(true);
        self.call_publish(json!({"recovering":true}));
        if replace {
            c.recovery_at.set(None);
        } else if c.recovery_at.get().is_none()
            && c.connection.borrow().is_some()
            && !c.attempt.borrow().as_ref().is_some_and(|a| a.ready)
        {
            c.recovery_at
                .set(Some((self.now.get() + 8000).min(deadline)));
        }
        self.call_schedule();
    }
    async fn join_call_media(&self, s: &Value) -> Result<()> {
        let c = self.controller();
        if c.connecting.get()
            || !c.running.get()
            || c.connection.borrow().is_some()
            || self.now.get() < c.retry_at.get()
            || c.recovery
                .borrow()
                .as_ref()
                .is_some_and(|r| r.deadline <= self.now.get())
        {
            return Ok(());
        }
        c.connecting.set(true);
        let connect_id = c.connect_id.get() + 1;
        c.connect_id.set(connect_id);
        let epoch = c.epoch.get();
        let result = async {
            let previous = self.joining_connection(s);
            let replace = c.recovery.borrow().as_ref().is_some_and(|r| r.replace)
                || previous["left_reason"] == "superseded";
            let path = format!("/rtc/sessions/{}/join", string(s, "id"));
            let pending = self.meeting_pending(&path);
            let body = if let Some(body) = pending {
                body
            } else if replace && previous.is_object() {
                let room = c
                    .takeover
                    .borrow()
                    .as_ref()
                    .filter(|t| s["id"] == t.session)
                    .map(|t| t.room.clone())
                    .unwrap_or_else(|| s["room_id"].clone());
                json!({"intent":"rejoin","room_id":room,"generation":previous["generation"]})
            } else {
                let mut body = json!({"intent":"initial"});
                if let Some((session, context)) = c.join_context.borrow().as_ref() {
                    if s["id"] == *session {
                        body["join_context_id"] = json!(context);
                    }
                }
                body
            };
            let requested = self.now.get();
            let result = self.call_write(&path, "POST", body).await?;
            if !self.call_current(epoch)
                || s["id"] != self.selected()["id"]
                || result["snapshot"]["version"].as_i64() < self.selected()["version"].as_i64()
            {
                return Ok(());
            }
            if let Some(server) = instant(&result["snapshot"]["server_time"]) {
                c.offset.set(server - self.now.get());
            }
            self.call_publish(json!({"selected":result["snapshot"]}));
            *c.join_context.borrow_mut() = None;
            if result["credential_status"] == "unavailable" {
                return Ok(());
            }
            *c.takeover.borrow_mut() = None;
            *c.history.borrow_mut() = None;
            if result["credential_status"] == "reuse_connected" {
                self.begin_call_recovery(true);
                return Ok(());
            }
            if !result["token"].is_string()
                || instant(&result["expires_at"])
                    .is_none_or(|t| t <= self.now.get() + c.offset.get())
            {
                return Ok(());
            }
            let end = instant(&result["snapshot"]["connection"]["phase_deadline"])
                .or_else(|| instant(&result["expires_at"]))
                .ok_or("bad_response")?;
            let server = instant(&result["snapshot"]["server_time"]).ok_or("bad_response")?;
            let deadline = requested + end - server;
            if deadline <= self.now.get() {
                c.joining.set(false);
                self.call_drop_media(false).await?;
                self.call_publish(json!({"error":"call_deadline"}));
                return Ok(());
            }
            let connection = text(&result, "connection_id")?;
            let previous = c
                .attempt
                .borrow()
                .as_ref()
                .filter(|a| a.connection == connection)
                .and_then(|a| a.deadline)
                .unwrap_or(deadline);
            let recovery = c
                .recovery
                .borrow()
                .as_ref()
                .map(|r| r.deadline)
                .unwrap_or(i64::MAX);
            *c.attempt.borrow_mut() = Some(Attempt {
                connection: connection.clone(),
                deadline: Some(previous.min(recovery)),
                ready: true,
            });
            if let Some(r) = c.recovery.borrow_mut().as_mut() {
                r.replace = false;
            }
            *c.connection.borrow_mut() = Some(connection.clone());
            self.call_publish(json!({"mediaActive":true}));
            self.call_schedule();
            self.call_media("connect", result).await?;
            if self.call_current(epoch) && c.connection.borrow().as_deref() == Some(&connection) {
                self.call_publish(json!({"error":""}));
            }
            Ok::<(), String>(())
        }
        .await;
        let mut terminal_error = None;
        if let Err(error) = result {
            if self.call_current(epoch) {
                let code = reason(&error);
                if matches!(
                    code,
                    "media_retry"
                        | "media_resync"
                        | "network"
                        | "timeout"
                        | "internal_error"
                        | "credential_unavailable"
                        | "cleanup_pending"
                        | "not_ready"
                ) || ((c.recovery.borrow().is_some() || c.attempt.borrow().is_some())
                    && matches!(
                        code,
                        "deployment_capacity_reached" | "control_plane_overloaded" | "rate_limited"
                    ))
                {
                    if code == "media_resync" {
                        self.begin_call_recovery(true);
                    }
                    self.call_drop_media(true).await?;
                    c.joining.set(true);
                    let failures = c.failures.get();
                    c.failures.set(failures + 1);
                    c.retry_at
                        .set(self.now.get() + (400_i64 * 2_i64.pow(failures.min(3))).min(3000));
                    self.call_publish(json!({"error":"","recovering":true}));
                } else {
                    c.joining.set(false);
                    self.call_drop_media(false).await?;
                    self.call_publish(json!({"error":code}));
                    self.call_attention();
                    terminal_error = Some(error);
                }
            }
        }
        if c.connect_id.get() == connect_id {
            c.connecting.set(false);
        }
        // Release the connection attempt before reporting a terminal failure,
        // so context-based joins can reject and the panel can retry explicitly.
        terminal_error.map_or(Ok(()), Err)
    }
    async fn resolve_call_acceptance(&self) -> Result<()> {
        let c = self.controller();
        let _lock = c.accepting.lock().await;
        let Some(intent) = c.acceptance.borrow().clone() else {
            return Ok(());
        };
        let epoch = c.epoch.get();
        let result = self.call_write(&intent.path, "POST", json!({})).await;
        if !self.call_current(epoch)
            || c.acceptance
                .borrow()
                .as_ref()
                .is_none_or(|a| a.session != intent.session)
        {
            return Ok(());
        }
        match result {
            Ok(result) => {
                *c.acceptance.borrow_mut() = None;
                if self.now.get() >= intent.deadline
                    || result["status"] == "ended"
                    || (result["status"] != "ringing"
                        && instant(&result["deadline"])
                            .is_some_and(|t| t <= self.now.get() + c.offset.get()))
                {
                    self.call_publish(json!({"error":"acceptance_deadline"}));
                    return Ok(());
                }
                c.joining.set(true);
                self.call_publish(json!({"selected":result,"error":""}));
                self.call_attention();
                Ok(())
            }
            Err(e) => {
                if self.meeting_pending(&intent.path).is_none() {
                    *c.acceptance.borrow_mut() = None;
                }
                Err(e)
            }
        }
    }
    pub(crate) async fn call_media_event(&self, a: &Value) -> Result {
        let c = self.controller();
        if !self.call_current(a["epoch"].as_u64().unwrap_or(u64::MAX))
            || c.connection.borrow().as_deref() != a["connectionId"].as_str()
        {
            return Ok(Value::Null);
        }
        let event = string(a, "event");
        match event {
            "screen" => self.call_publish(json!({"screen":a["enabled"]==true})),
            "disconnected" => {
                self.begin_call_recovery(true);
                self.invalidate_call();
            }
            "reconnecting" | "reconnected" => {
                if let Some(attempt) = c.attempt.borrow_mut().as_mut() {
                    attempt.ready = event == "reconnected";
                }
                if event == "reconnected" {
                    c.recovery_at.set(None);
                } else {
                    self.begin_call_recovery(false);
                }
                self.invalidate_call();
            }
            _ => return Err("invalid_media_event".into()),
        }
        Ok(Value::Null)
    }
    async fn run_call_command(&self, op: &str, a: &Value) -> Result {
        let c = self.controller();
        let epoch = c.epoch.get();
        match op {
            "preferences" => {
                let p = self.call_read("/rtc/preferences").await?;
                if self.call_current(epoch) {
                    self.apply_call_preferences(p);
                }
            }
            "savePreferences" => {
                if let Some(pending) = self.meeting_pending("/rtc/preferences") {
                    if pending != *a {
                        self.call_write("/rtc/preferences", "PATCH", pending)
                            .await?;
                    }
                }
                let p = self
                    .call_write("/rtc/preferences", "PATCH", a.clone())
                    .await?;
                if self.call_current(epoch) {
                    self.apply_call_preferences(p);
                    self.refresh_call().await?;
                }
            }
            "begin" => {
                if self.call_value()["creationEnabled"] != true {
                    return Err("creation_disabled".into());
                }
                if !self.prepare_call_join().await? {
                    return Ok(Value::Null);
                }
                let mode = text(a, "mode")?;
                if !matches!(mode.as_str(), "audio" | "video") {
                    return Err("invalid_arguments".into());
                }
                let resolved = a["destination"].clone();
                if !self.call_current(epoch) {
                    return Ok(Value::Null);
                }
                let mut body = json!({"media_mode":mode});
                for (source, target) in [
                    ("conversationId", "conversation_id"),
                    ("userIds", "user_ids"),
                    ("targets", "targets"),
                ] {
                    if let Some(v) = resolved.get(source) {
                        body[target] = v.clone();
                    }
                }
                let s = self.call_write("/rtc/sessions", "POST", body).await?;
                if !self.call_current(epoch) {
                    return Ok(Value::Null);
                }
                *c.history.borrow_mut() = None;
                c.joining.set(true);
                self.call_publish(json!({"selected":s}));
                self.call_attention();
                self.refresh_call().await?;
            }
            "joinContext" => {
                let context = id(a, "contextId")?;
                let summary = self.call_read(&format!("/api/v1/join-contexts/{context}")).await?;
                let session_id = id(&summary["context"], "meeting_id")?;
                if summary["context"]["id"] != context || summary["can_join"] != true
                    || summary["waiting_for_host"] == true
                    || !matches!(summary["media_mode"].as_str(), Some("audio" | "video"))
                    || instant(&summary["context"]["expires_at"]).is_none_or(|t| t <= self.now.get() + c.offset.get()) {
                    return Err("meeting_unavailable".into());
                }
                if !self.call_current(epoch) || !self.prepare_call_join().await? {
                    return Ok(Value::Null);
                }
                let session = json!({"id":session_id,"version":0,"status":summary["status"],"media_mode":summary["media_mode"],"participants":[],"allowed_actions":["join"]});
                *c.join_context.borrow_mut() = Some((session_id, context));
                self.remember_join(&session);
                c.joining.set(true);
                self.call_publish(json!({"selected":session}));
                self.call_attention();
                self.join_call_media(&session).await?;
                self.refresh_call().await?;
            }
            "open" | "select" => {
                let id = id(a, "sessionId")?;
                if self.selected()["id"] != id
                    && (c.connection.borrow().is_some() || c.connecting.get() || c.joining.get())
                {
                    return Err("call_active".into());
                }
                let s = self.call_read(&format!("/rtc/sessions/{id}")).await?;
                if self.call_current(epoch) {
                    self.call_publish(json!({"selected":s,"error":""}));
                    self.call_attention();
                    self.refresh_call().await?;
                }
            }
            "accept" | "reject" | "join" => {
                let id = id(a, "sessionId")?;
                // Caller-supplied snapshots never authorize a command. Reuse only
                // Core-observed state, fetching a missing session if necessary.
                let selected = self.selected();
                let session = list(&self.call_value()["sessions"])
                    .into_iter()
                    .chain(if selected.is_object() {
                        Some(selected)
                    } else {
                        None
                    })
                    .find(|s| s["id"] == id);
                let s = if let Some(s) = session {
                    s
                } else {
                    self.call_read(&format!("/rtc/sessions/{id}")).await?
                };
                if !self.call_current(epoch) {
                    return Ok(json!("failed"));
                }
                if op == "join" {
                    if !self.prepare_call_join().await? {
                        return Ok(Value::Null);
                    }
                    self.remember_join(&s);
                    c.joining.set(true);
                    self.call_publish(json!({"selected":s}));
                    self.call_attention();
                    if !matches!(string(&s, "status"), "preparing" | "ringing" | "ended") {
                        self.join_call_media(&s).await?;
                    }
                    self.refresh_call().await?;
                } else {
                    let invitation = list(&s["invitations"]).into_iter().find(|i| {
                        i["status"] == "pending"
                            && matches_actor(i, &self.account.borrow())
                            && instant(&i["expires_at"])
                                .is_some_and(|deadline| deadline > self.now.get() + c.offset.get())
                    });
                    let Some(invitation) = invitation else {
                        return Ok(json!("failed"));
                    };
                    let path = format!("/rtc/invitations/{}/{}", string(&invitation, "id"), op);
                    if op == "reject" {
                        self.call_write(&path, "POST", json!({})).await?;
                        self.refresh_call().await?;
                    } else {
                        if !self.prepare_call_join().await? {
                            return Ok(json!("failed"));
                        }
                        if instant(&invitation["expires_at"])
                            .is_none_or(|deadline| deadline <= self.now.get() + c.offset.get())
                        {
                            self.call_drop_media(false).await?;
                            return Ok(json!("failed"));
                        }
                        self.remember_join(&s);
                        *c.acceptance.borrow_mut() = Some(Acceptance {
                            session: id,
                            path,
                            deadline: self.now.get() + 30000,
                        });
                        self.resolve_call_acceptance().await?;
                        let accepted = c.joining.get();
                        self.refresh_call().await?;
                        return Ok(json!(if accepted { "accepted" } else { "failed" }));
                    }
                }
            }
            "takeover" => {
                let s = self.selected();
                if !s.is_object() {
                    return Ok(Value::Null);
                }
                let active = list(&s["connections"])
                    .into_iter()
                    .find(|v| matches_actor(v, &self.account.borrow()) && v["status"] != "left");
                let Some(active) = active else {
                    return Ok(Value::Null);
                };
                if !self.prepare_call_join().await? {
                    return Ok(Value::Null);
                }
                let result = self
                    .call_write(
                        &format!("/rtc/sessions/{}/takeover", string(&s, "id")),
                        "POST",
                        json!({"room_id":s["room_id"],"generation":active["generation"]}),
                    )
                    .await?;
                if !self.call_current(epoch) || self.selected()["id"] != s["id"] {
                    return Ok(Value::Null);
                }
                let target = list(&result["snapshot"]["connections"])
                    .into_iter()
                    .find(|v| {
                        v["id"] == result["connection_id"]
                            && v["generation"] == result["generation"]
                    })
                    .ok_or("bad_takeover")?;
                let replacement =
                    target["status"] == "left" && target["left_reason"] == "superseded";
                *c.takeover.borrow_mut() = if replacement {
                    Some(Takeover {
                        session: text(&result, "session_id")?,
                        room: result["room_id"].clone(),
                        connection: target,
                    })
                } else {
                    None
                };
                self.call_publish(json!({"selected":result["snapshot"]}));
                c.joining.set(true);
                if replacement {
                    self.begin_call_recovery(true);
                }
                self.refresh_call().await?;
            }
            "rejoin" => {
                if self.selected()["connection"].is_object() {
                    self.begin_call_recovery(true);
                    self.call_drop_media(true).await?;
                    c.retry_at.set(0);
                    self.refresh_call().await?;
                }
            }
            "leave" => {
                let s = self.selected();
                if !s.is_object() {
                    return Ok(Value::Null);
                }
                c.joining.set(false);
                *c.acceptance.borrow_mut() = None;
                self.call_drop_media(false).await?;
                let epoch = c.epoch.get();
                if !self.call_current(epoch) || self.selected()["id"] != s["id"] {
                    return Ok(Value::Null);
                }
                let path = format!(
                    "/rtc/sessions/{}/{}",
                    string(&s, "id"),
                    if a["end"] == true { "end" } else { "leave" }
                );
                let result = self.call_write(&path, "POST", json!({})).await?;
                if self.call_current(epoch) && self.selected()["id"] == s["id"] {
                    self.call_publish(json!({"selected":result}));
                    self.call_attention();
                    self.refresh_call().await?;
                }
            }
            "microphone" | "camera" | "screen" => {
                self.toggle_call_media(op).await?;
            }
            "requestMicrophone" => {
                let s = self.selected();
                if s.is_object() {
                    let user = id(a, "userId")?;
                    let result = self
                        .call_write(
                            &format!(
                                "/rtc/sessions/{}/participants/{user}/request-microphone",
                                string(&s, "id")
                            ),
                            "POST",
                            json!({"expected_version":s["version"]}),
                        )
                        .await?;
                    if self.call_current(epoch) && self.selected()["id"] == s["id"] {
                        self.call_publish(json!({"selected":result}));
                        self.refresh_call().await?;
                    }
                }
            }
            "respondMicrophone" => {
                self.respond_call_microphone(a).await?;
            }
            "update" => {
                let mut s = self.selected();
                if !s.is_object() {
                    return Ok(Value::Null);
                }
                let suffix = if a["userId"].is_string() {
                    format!("/participants/{}", id(a, "userId")?)
                } else {
                    String::new()
                };
                let path = format!("/rtc/sessions/{}{suffix}", string(&s, "id"));
                if let Some(pending) = self.meeting_pending(&path) {
                    let confirmed = self.call_write(&path, "PATCH", pending).await?;
                    if !self.call_current(epoch) || self.selected()["id"] != s["id"] {
                        return Ok(Value::Null);
                    }
                    self.call_publish(json!({"selected":confirmed}));
                    self.refresh_call().await?;
                    s = self.selected();
                }
                let mut body = a["body"].as_object().ok_or("invalid_arguments")?.clone();
                body.insert("expected_version".into(), s["version"].clone());
                let result = self.call_write(&path, "PATCH", Value::Object(body)).await?;
                if self.call_current(epoch) && self.selected()["id"] == s["id"] {
                    self.call_publish(json!({"selected":result}));
                    self.call_attention();
                    self.refresh_call().await?;
                }
            }
            "invite" => {
                let s = self.selected();
                if !s.is_object() || (a["sessionId"].is_string() && s["id"] != a["sessionId"]) {
                    return Err("stale_meeting".into());
                }
                let body = if a["userIds"].is_array() {
                    json!({"user_ids":a["userIds"]})
                } else {
                    json!({"targets":a["targets"]})
                };
                self.call_write(
                    &format!("/rtc/sessions/{}/invitations", string(&s, "id")),
                    "POST",
                    body,
                )
                .await?;
                self.refresh_call().await?;
            }
            _ => return Err("unknown_command".into()),
        }
        Ok(Value::Null)
    }
    async fn toggle_call_media(&self, op: &str) -> Result<()> {
        let c = self.controller();
        let s = self.selected();
        let epoch = c.epoch.get();
        let v = self.call_value();
        let p = participant(&s, &self.account.borrow());
        let next = v[op] != true;
        if op == "microphone"
            && (s["connection"]["connection_phase"] != "connected"
                || (v["recovering"] == true && next)
                || !p.is_object()
                || p["microphone_blocked"] == true
                || p["audio_blocked"] == true)
        {
            return Err("microphone_unavailable".into());
        }
        if op == "camera" && s["media_mode"] != "video" {
            return Err("audio_only".into());
        }
        if op == "screen" && s["media_mode"] != "video" {
            return Err("audio_only".into());
        }
        if s["connection"]["connection_phase"] != "connected" || (v["recovering"] == true && next) {
            return Ok(());
        }
        if op == "screen" {
            self.call_media(
                "screenAudioAllowed",
                json!({"enabled":p.is_object()&&p["removed"]!=true&&p["audio_blocked"]!=true}),
            )
            .await?;
        }
        let applied = self.call_media(op,json!({"enabled":next,"audio":p.is_object()&&p["removed"]!=true&&p["audio_blocked"]!=true})).await?;
        if !self.call_current(epoch) {
            return Ok(());
        }
        let current = self.selected();
        let me = participant(&current, &self.account.borrow());
        let muted_mid_toggle = op == "microphone"
            && next
            && me["microphone_mute_version"].as_u64().unwrap_or(0)
                > p["microphone_mute_version"].as_u64().unwrap_or(0);
        if next
            && (current["id"] != s["id"]
                || current["status"] == "ended"
                || current["connection"]["id"] != s["connection"]["id"]
                || c.connection.borrow().as_deref() != s["connection"]["id"].as_str()
                || current["connection"]["connection_phase"] != "connected"
                || self.call_value()["recovering"] == true
                || !me.is_object()
                || me["removed"] == true
                || (op == "microphone"
                    && (me["microphone_blocked"] == true
                        || me["audio_blocked"] == true
                        || muted_mid_toggle))
                || (op == "camera" && !c.foreground.get()))
        {
            self.call_media(op, json!({"enabled":false})).await?;
            self.call_publish(json!({op:false}));
            if muted_mid_toggle {
                self.call_publish(json!({"mutedNotice":"你已被主持人静音，可随时重新开启麦克风"}));
            }
            return Ok(());
        }
        if op == "screen" {
            self.call_media("screenAudioAllowed",json!({"enabled":me.is_object()&&me["removed"]!=true&&me["audio_blocked"]!=true&&current["media_mode"]=="video"})).await?;
        }
        if self.call_current(epoch) {
            self.call_publish(
                json!({op:if op == "screen" { applied.as_bool().unwrap_or(next) } else { next }}),
            );
            if op == "microphone" {
                self.call_publish(json!({"mutedNotice":""}));
            }
        }
        Ok(())
    }
    async fn respond_call_microphone(&self, a: &Value) -> Result<()> {
        let c = self.controller();
        let mut s = self.selected();
        let epoch = c.epoch.get();
        let request = id(a, "requestId")?;
        if self.call_value()["microphoneRequest"]["microphone_request_id"] != request {
            return Err("microphone_request_expired".into());
        }
        let path = format!(
            "/rtc/sessions/{}/microphone-request/respond",
            string(&s, "id")
        );
        let body = json!({"microphone_request_id":request,"accepted":a["accepted"]==true});
        if let Some(pending) = self.meeting_pending(&path) {
            if pending != body {
                match self.call_write(&path, "POST", pending).await {
                    Ok(confirmed) => {
                        if !self.call_current(epoch) || self.selected()["id"] != s["id"] {
                            return Ok(());
                        }
                        self.call_publish(json!({"selected":confirmed}));
                    }
                    Err(e)
                        if matches!(
                            reason(&e),
                            "microphone_request_expired" | "microphone_request_unavailable"
                        ) => {}
                    Err(e) => return Err(e),
                }
                self.refresh_call().await?;
                if !self.call_current(epoch) {
                    return Ok(());
                }
                s = self.selected();
                if self.call_value()["microphoneRequest"]["microphone_request_id"] != request {
                    return Err("microphone_request_expired".into());
                }
            }
        }
        let connection = s["connection"]["id"].clone();
        let expires = self.local_deadline(
            &self.call_value()["microphoneRequest"]["microphone_request_expires_at"],
        );
        let mute_version = participant(&s, &self.account.borrow())["microphone_mute_version"]
            .as_u64()
            .unwrap_or(0);
        let result = self.call_write(&path, "POST", body).await?;
        if !self.call_current(epoch) || self.selected()["id"] != s["id"] {
            return Ok(());
        }
        self.call_publish(json!({"selected":result}));
        let allowed = || {
            let current = self.selected();
            let me = participant(&current, &self.account.borrow());
            self.call_current(epoch)
                && expires.is_some_and(|t| t > self.now.get())
                && current["id"] == s["id"]
                && current["connection"]["id"] == connection
                && c.connection.borrow().as_deref() == connection.as_str()
                && current["connection"]["connection_phase"] == "connected"
                && self.call_value()["recovering"] != true
                && me.is_object()
                && me["removed"] != true
                && me["audio_blocked"] != true
                && me["microphone_blocked"] != true
                && me["microphone_mute_version"].as_u64().unwrap_or(0) <= mute_version
        };
        if a["accepted"] == true && allowed() && self.call_value()["microphone"] != true {
            self.call_media("microphone", json!({"enabled":true}))
                .await?;
            if allowed() {
                self.call_publish(json!({"microphone":true}));
            } else if self.call_current(epoch) {
                self.call_media("microphone", json!({"enabled":false}))
                    .await?;
                self.call_publish(json!({"microphone":false}));
                let current = self.selected();
                let me = participant(&current, &self.account.borrow());
                if current["id"] == s["id"]
                    && me["microphone_mute_version"].as_u64().unwrap_or(0) > mute_version
                {
                    self.call_publish(
                        json!({"mutedNotice":"你已被主持人静音，可随时重新开启麦克风"}),
                    );
                }
            }
        }
        self.refresh_call().await
    }
    pub(super) async fn meeting_control(&self, op: &str, a: &Value) -> Result {
        let c = self.controller();
        let name = op
            .strip_prefix("integrations.meetings.control.")
            .ok_or("unknown_command")?;
        match name {
            "start" => {
                if !c.running.replace(true) {
                    c.capabilities.set(false);
                }
                self.refresh_call().await?;
                return Ok(self.call_value());
            }
            "stop" => {
                c.running.set(false);
                c.epoch.set(c.epoch.get() + 1);
                c.operation.set(c.operation.get() + 1);
                c.timer.set(c.timer.get() + 1);
                c.joining.set(false);
                *c.acceptance.borrow_mut() = None;
                *c.attempt.borrow_mut() = None;
                *c.recovery.borrow_mut() = None;
                *c.connection.borrow_mut() = None;
                *c.history.borrow_mut() = None;
                *c.takeover.borrow_mut() = None;
                *c.observed_mute.borrow_mut() = None;
                *c.join_context.borrow_mut() = None;
                c.recovery_at.set(None);
                c.connecting.set(false);
                c.connect_id.set(c.connect_id.get() + 1);
                c.retry_at.set(0);
                c.failures.set(0);
                c.capabilities.set(false);
                c.configuration_dirty.set(true);
                *c.value.borrow_mut() = Controller::default().value.into_inner();
                self.call_media("disconnect", Value::Null).await?;
                return Ok(Value::Null);
            }
            "snapshot" => return Ok(self.call_value()),
            "refresh" => {
                self.refresh_call().await?;
                return Ok(Value::Null);
            }
            "foreground" => {
                c.foreground.set(a["foreground"] == true);
                if a["foreground"] == true {
                    self.refresh_call().await?;
                } else {
                    if a["stopCamera"] == true {
                        self.call_media("camera", json!({"enabled":false})).await?;
                        self.call_publish(json!({"camera":false}));
                    }
                    self.call_schedule();
                }
                return Ok(Value::Null);
            }
            "clearError" => {
                self.call_publish(json!({"error":""}));
                return Ok(Value::Null);
            }
            "close" => {
                if c.connection.borrow().is_some() || c.connecting.get() || c.joining.get() {
                    self.emit("meeting.minimize", Value::Null);
                } else {
                    self.call_publish(json!({"selected":null,"error":""}));
                    self.call_attention();
                }
                return Ok(Value::Null);
            }
            _ => {}
        }
        if !c.running.get() {
            return Ok(json!("ignored"));
        }
        let preempt = name == "leave";
        let v = self.call_value();
        // Local microphone shutdown must remain available during a pending
        // camera publication or system screen picker. Do not supersede the
        // pending business operation or clear its busy state.
        if name == "microphone" && v["busy"] == true && v["microphone"] == true {
            if c.muting.replace(true) {
                return Ok(json!("ignored"));
            }
            let epoch = c.epoch.get();
            let result = self
                .call_media("microphone", json!({"enabled":false}))
                .await;
            c.muting.set(false);
            if self.call_current(epoch) {
                match result {
                    Ok(_) => self.call_publish(json!({"microphone":false})),
                    Err(e) => self.call_publish(json!({"error":reason(&e)})),
                }
            }
            return Ok(Value::Null);
        }
        if if preempt {
            v["leaving"] == true
        } else {
            v["busy"] == true
        } {
            return Ok(json!("ignored"));
        }
        let operation = c.operation.get() + 1;
        c.operation.set(operation);
        self.call_publish(json!({"busy":true,"leaving":preempt,"error":""}));
        let result = self.run_call_command(name, a).await;
        // The code-entry panel must retain its context on failure instead of
        // treating an error published to room controls as a successful join.
        let join_error = if name == "joinContext" { result.as_ref().err().cloned() } else { None };
        let result = match result {
            Ok(v) => v,
            Err(e) => {
                if c.operation.get() == operation {
                    self.call_publish(json!({"error":reason(&e)}));
                    self.call_attention();
                    self.invalidate_call();
                }
                if name == "accept" {
                    json!(if c.acceptance.borrow().is_some() {
                        "pending"
                    } else {
                        "failed"
                    })
                } else {
                    Value::Null
                }
            }
        };
        if c.operation.get() == operation {
            self.call_publish(json!({"busy":false,"leaving":false}));
            self.call_schedule();
        }
        if let Some(error) = join_error { return Err(error); }
        Ok(result)
    }
}
