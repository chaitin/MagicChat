use super::*;
use crate::time::instant;

#[derive(Default)]
pub(super) struct Native {
    credentials: RefCell<Value>,
    origin: RefCell<String>,
    issuer: RefCell<String>,
    device: RefCell<String>,
    ring_device: RefCell<String>,
    epoch: Cell<u64>,
    login: Mutex<()>,
    pending: RefCell<HashMap<String, (Value, String)>>,
    write_keys: Mutex<()>,
    sessions: RefCell<HashMap<String, Value>>,
    preferences: RefCell<Value>,
    preference_revision: Cell<u64>,
}

fn route(path: &str, method: &str) -> Result<String> {
    let pathname = path.split('?').next().unwrap_or(path);
    if path.len() > 4096 || path.contains(['\\', '#']) || pathname.contains('%') {
        return Err("invalid_meeting_path".into());
    }
    let parsed = Url::parse(&format!("https://meeting.invalid{path}"))
        .map_err(|_| "invalid_meeting_path")?;
    if parsed.origin().ascii_serialization() != "https://meeting.invalid" || !path.starts_with('/')
    {
        return Err("invalid_meeting_path".into());
    }
    let raw = parsed.path();
    let parts = raw.split('/').skip(1).collect::<Vec<_>>();
    let valid = |id: &str| uuid(id).is_ok();
    let get = method == "GET";
    let permitted = match parts.as_slice() {
        ["rtc", "capabilities"] => get,
        ["rtc", "preferences"] | ["api", "v1", "preferences"] => {
            matches!(method, "GET" | "PATCH") && parsed.query().is_none()
        }
        ["rtc", "sessions"] => method == "POST" && parsed.query().is_none(),
        ["rtc", "sessions", "active"] => {
            get && parsed
                .query_pairs()
                .all(|(key, value)| key == "offset" && value.parse::<u32>().is_ok())
        }
        ["rtc", "sessions", session] if valid(session) => {
            matches!(method, "GET" | "PATCH") && parsed.query().is_none()
        }
        ["rtc", "sessions", session, action] if valid(session) => {
            method == "POST"
                && [
                    "join",
                    "takeover",
                    "activate",
                    "heartbeat",
                    "leave",
                    "end",
                    "invitations",
                ]
                .contains(action)
                && parsed.query().is_none()
        }
        ["rtc", "sessions", session, "participants", participant]
            if valid(session) && valid(participant) =>
        {
            method == "PATCH" && parsed.query().is_none()
        }
        ["rtc", "sessions", session, "participants", participant, "request-microphone"]
            if valid(session) && valid(participant) =>
        {
            method == "POST" && parsed.query().is_none()
        }
        ["rtc", "sessions", session, "microphone-request", "respond"] if valid(session) => {
            method == "POST" && parsed.query().is_none()
        }
        ["rtc", "invitations", invitation, action] if valid(invitation) => {
            method == "POST" && ["accept", "reject"].contains(action) && parsed.query().is_none()
        }
        ["api", "v1", "directory", kind] => {
            get && ["users", "groups"].contains(kind)
                && parsed.query_pairs().all(|(key, _)| {
                    ["query", "keyword", "cursor", "limit", "offset"].contains(&key.as_ref())
                })
        }
        ["api", "v1", "conversations", "direct"] => method == "POST" && parsed.query().is_none(),
        ["api", "v1", "scheduled-meetings"] => matches!(method, "GET" | "POST") && parsed.query().is_none(),
        ["api", "v1", "join-contexts"] => method == "POST" && parsed.query().is_none(),
        ["api", "v1", "join-contexts", context] if valid(context) => get && parsed.query().is_none(),
        ["api", "v1", "meetings", session, "share-link"] if valid(session) => {
            matches!(method, "GET" | "POST" | "PATCH" | "DELETE") && parsed.query().is_none()
        }
        ["api", "v1", "meetings", session, "invite"] if valid(session) => {
            method == "POST" && parsed.query().is_none()
        }
        _ => false,
    };
    if !permitted {
        return Err("invalid_meeting_path".into());
    }
    let mut target = pathname
        .replacen("/rtc/capabilities", "/api/v1/capabilities", 1)
        .replacen("/rtc/preferences", "/api/v1/preferences", 1)
        .replacen("/rtc/sessions", "/api/v1/meetings", 1)
        .replacen("/rtc/invitations", "/api/v1/invitations", 1)
        .replace("/microphone-request/respond", "/respond_microphone");
    if target.ends_with("/invitations") {
        target = target.trim_end_matches("/invitations").to_owned() + "/invite";
    }
    if let Some((_, query)) = path.split_once('?') {
        target.push('?');
        target.push_str(query);
    }
    Ok(target)
}
fn preferences(value: &Value) -> Result {
    if !matches!(
        value["receive_calls"].as_str(),
        Some("members" | "friends" | "nobody")
    ) || !value["do_not_disturb"].is_boolean()
        || (value.get("device_ring_enabled").is_some()
            && !value["device_ring_enabled"].is_boolean())
    {
        return Err("bad_response".into());
    }
    Ok(
        json!({"receive_calls":value["receive_calls"],"do_not_disturb":value["do_not_disturb"],"device_ring_enabled":value["device_ring_enabled"]!=false}),
    )
}
impl Client {
    pub(super) fn meeting_origin(&self) -> String {
        self.integrations.native.origin.borrow().clone()
    }
    pub(super) fn meeting_pending(&self, path: &str) -> Option<Value> {
        self.integrations
            .native
            .pending
            .borrow()
            .get(path)
            .map(|(body, _)| body.clone())
    }
    pub(super) fn clear_meeting_pending(&self, path: &str) {
        self.integrations.native.pending.borrow_mut().remove(path);
    }
    fn check_meeting_epoch(&self, epoch: u64) -> Result<()> {
        if !self.ready.get() || self.integrations.native.epoch.get() != epoch {
            return Err("closed".into());
        }
        Ok(())
    }
    async fn meeting_external(
        &self,
        url: String,
        method: &str,
        body: Value,
        token: Option<&str>,
        key: Option<&str>,
        form: bool,
    ) -> Result {
        let native = &self.integrations.native;
        let mut headers = json!({"X-RTC-Device-ID":*native.device.borrow(),"X-RTC-Ring-Device-ID":*native.ring_device.borrow(),"X-RTC-Protocol":"participant-v2"});
        if let Some(token) = token {
            headers["Authorization"] = json!(format!("Bearer {token}"));
        }
        if let Some(key) = key {
            headers["Idempotency-Key"] = json!(key);
        }
        self.io("integration",json!({"action":"external","url":url,"method":method,"body":body,"headers":headers,"form":form})).await
    }
    async fn meeting_login(&self, epoch: u64) -> Result {
        let native = &self.integrations.native;
        let _lock = native.login.lock().await;
        self.check_meeting_epoch(epoch)?;
        let current = native.credentials.borrow().clone();
        if instant(&current["expires_at"]).is_some_and(|t| t > self.now.get() + 5000) {
            return Ok(current);
        }
        let mut base = native.origin.borrow().clone();
        let issuer = if base.is_empty() {
            let launch = parse_launch(
                &self
                    .integration_request("GET", "/rtc/launch", Value::Null, false)
                    .await?,
            )?;
            self.check_meeting_epoch(epoch)?;
            if launch["enabled"] != true {
                return Err("meeting_disabled".into());
            }
            base = text(&launch, "url")?;
            origin(&text(&launch, "identity_origin")?)?
        } else {
            native.issuer.borrow().clone()
        };
        let pkce = self.io("integration", json!({"action":"pkce"})).await?;
        let verifier = text(&pkce, "verifier")?;
        let challenge = text(&pkce, "challenge")?;
        let login = self
            .meeting_external(
                format!("{base}/api/v1/native/login"),
                "POST",
                json!({"challenge":challenge}),
                None,
                None,
                false,
            )
            .await?;
        self.check_meeting_epoch(epoch)?;
        let authorize = text(&login, "authorize_url")?;
        let transaction = text(&login, "transaction")?;
        let parsed = Url::parse(&authorize).map_err(|_| "invalid_authorize")?;
        let state = parsed
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.to_string())
            .ok_or("invalid_authorize")?;
        let grant = self
            .bootstrap_identity(
                &json!({"authorizeUrl":authorize,"transaction":transaction,"issuer":issuer}),
            )
            .await?;
        self.check_meeting_epoch(epoch)?;
        let code = self
            .meeting_external(
                format!("{issuer}/oidc/native-code"),
                "POST",
                json!({"code":text(&grant,"code")?,"view_transaction":transaction}),
                None,
                None,
                true,
            )
            .await?;
        if code["state"] != state {
            return Err("invalid_authorize".into());
        }
        let value=self.meeting_external(format!("{base}/api/v1/native/session"),"POST",json!({"transaction":transaction,"verifier":verifier,"code":text(&code,"code")?,"state":state}),None,None,false).await?;
        let token = text(&value, "token")?;
        if self.check_meeting_epoch(epoch).is_err()
            || value["principal"]["user_id"] != *self.account.borrow()
            || instant(&value["expires_at"]).is_none()
        {
            let _ = self
                .meeting_external(
                    format!("{base}/api/v1/native/logout"),
                    "POST",
                    json!({}),
                    Some(&token),
                    None,
                    false,
                )
                .await;
            return Err("account_mismatch".into());
        }
        *native.origin.borrow_mut() = base.clone();
        *native.issuer.borrow_mut() = issuer;
        *native.credentials.borrow_mut() = value.clone();
        self.emit("meeting.session", json!({"origin":base}));
        Ok(value)
    }
    fn finish_meeting_write(&self, path: &str, key: Option<&str>) {
        let native = &self.integrations.native;
        let matches = native
            .pending
            .borrow()
            .get(path)
            .is_some_and(|(_, current)| Some(current.as_str()) == key);
        if matches {
            native.pending.borrow_mut().remove(path);
        }
    }
    fn observe_meeting(&self, mut value: Value, revision: u64) -> Result {
        let native = &self.integrations.native;
        let id = id(&value, "id")?;
        seq(&value["version"])?;
        let previous = native.sessions.borrow().get(&id).cloned();
        if let Some(previous) =
            previous.filter(|p| p["version"].as_i64() > value["version"].as_i64())
        {
            value = previous;
        }
        if revision != native.preference_revision.get() && native.preferences.borrow().is_object() {
            value["device_ring_enabled"] =
                native.preferences.borrow()["device_ring_enabled"].clone();
        }
        if native.sessions.borrow().len() < 1024 || native.sessions.borrow().contains_key(&id) {
            native.sessions.borrow_mut().insert(id, value.clone());
        }
        Ok(value)
    }
    pub(super) async fn native_meeting_call(&self, op: &str, a: &Value) -> Result {
        let native = &self.integrations.native;
        match op {
            "integrations.meetings.configure" => {
                *native.device.borrow_mut() = text(a, "deviceId")?;
                *native.ring_device.borrow_mut() = text(a, "ringDeviceId")?;
                Ok(Value::Null)
            }
            "integrations.meetings.close" => {
                native.epoch.set(native.epoch.get() + 1);
                let value = native.credentials.replace(Value::Null);
                let base = native.origin.replace(String::new());
                native.issuer.borrow_mut().clear();
                native.pending.borrow_mut().clear();
                native.sessions.borrow_mut().clear();
                *native.preferences.borrow_mut() = Value::Null;
                self.emit("meeting.session", json!({"origin":""}));
                if let Some(token) = value["token"].as_str() {
                    let _ = self
                        .meeting_external(
                            format!("{base}/api/v1/native/logout"),
                            "POST",
                            json!({}),
                            Some(token),
                            None,
                            false,
                        )
                        .await;
                }
                Ok(Value::Null)
            }
            "integrations.meetings.request" => {
                let epoch = native.epoch.get();
                let preference_revision = native.preference_revision.get();
                let path = text(a, "path")?;
                let method = a["method"].as_str().unwrap_or("GET");
                let target = route(&path, method)?;
                if path == "/rtc/capabilities" {
                    let config = parse_launch(
                        &self
                            .integration_request("GET", "/rtc/launch", Value::Null, false)
                            .await?,
                    )?;
                    if config["enabled"] != true {
                        return Ok(
                            json!({"enabled":false,"available":false,"participant_protocols":[]}),
                        );
                    }
                }
                let mut body = a.get("body").cloned().unwrap_or_else(|| {
                    if method == "GET" {
                        Value::Null
                    } else {
                        json!({})
                    }
                });
                if (method == "GET" && !body.is_null()) || (method != "GET" && !body.is_object()) {
                    return Err("invalid_arguments".into());
                }
                if let Some(users) = body.get("user_ids").cloned() {
                    body["principal_ids"] = users;
                    body.as_object_mut().unwrap().remove("user_ids");
                }
                let key = if method != "GET" {
                    let _keys = native.write_keys.lock().await;
                    let pending = native.pending.borrow().get(&path).cloned();
                    if let Some((original, key)) = pending {
                        if original != body {
                            return Err("operation_pending".into());
                        }
                        Some(key)
                    } else {
                        let key = if let Some(key) = a["key"].as_str() {
                            key.to_owned()
                        } else {
                            let issued = self.now.get();
                            let random = self.io("uuid", Value::Null).await?;
                            let mut key = uuid(random.as_str().ok_or("invalid_id")?)?.into_bytes();
                            let time = format!("{:012x}", issued.max(0) as u64 & 0xffffffffffff);
                            key[..8].copy_from_slice(&time.as_bytes()[..8]);
                            key[9..13].copy_from_slice(&time.as_bytes()[8..12]);
                            key[14] = b'7';
                            String::from_utf8(key).map_err(|_| "invalid_id")?
                        };
                        if key.is_empty()
                            || key.len() > 256
                            || key
                                .bytes()
                                .any(|b| !b.is_ascii_alphanumeric() && !b"_-".contains(&b))
                        {
                            return Err("invalid_idempotency_key".into());
                        }
                        native
                            .pending
                            .borrow_mut()
                            .insert(path.clone(), (body.clone(), key.clone()));
                        Some(key)
                    }
                } else {
                    None
                };
                let mut auth = match self.meeting_login(epoch).await {
                    Ok(value) => value,
                    Err(error) => {
                        let reason = error.rsplit(':').next().unwrap_or(&error);
                        if !matches!(
                            reason,
                            "network" | "timeout" | "internal_error" | "credential_unavailable"
                        ) {
                            self.finish_meeting_write(&path, key.as_deref());
                        }
                        return Err(error);
                    }
                };
                self.check_meeting_epoch(epoch)?;
                let base = native.origin.borrow().clone();
                // A native credential can be retired before its advertised expiry.
                // Refresh it once, keeping the same write body and idempotency key.
                let mut result = self
                    .meeting_external(
                        format!("{base}{target}"),
                        method,
                        body.clone(),
                        Some(&text(&auth, "token")?),
                        key.as_deref(),
                        false,
                    )
                    .await;
                self.check_meeting_epoch(epoch)?;
                if result
                    .as_ref()
                    .err()
                    .is_some_and(|e| e.rsplit(':').next() == Some("meeting_unauthorized"))
                {
                    if native.credentials.borrow()["token"] == auth["token"] {
                        *native.credentials.borrow_mut() = Value::Null;
                    }
                    auth = match self.meeting_login(epoch).await {
                        Ok(value) => value,
                        Err(error) => {
                            let reason = error.rsplit(':').next().unwrap_or(&error);
                            if !matches!(
                                reason,
                                "network" | "timeout" | "internal_error" | "credential_unavailable"
                            ) {
                                self.finish_meeting_write(&path, key.as_deref());
                            }
                            return Err(error);
                        }
                    };
                    self.check_meeting_epoch(epoch)?;
                    result = self
                        .meeting_external(
                            format!("{base}{target}"),
                            method,
                            body,
                            Some(&text(&auth, "token")?),
                            key.as_deref(),
                            false,
                        )
                        .await;
                }
                self.check_meeting_epoch(epoch)?;
                match result {
                    Ok(mut value) => {
                        if method != "GET" {
                            self.finish_meeting_write(&path, key.as_deref());
                        }
                        if target == "/api/v1/preferences" {
                            value = preferences(&value)?;
                            if method != "GET" {
                                native
                                    .preference_revision
                                    .set(native.preference_revision.get() + 1);
                            }
                            if method == "GET"
                                && preference_revision != native.preference_revision.get()
                            {
                                value = native.preferences.borrow().clone();
                            } else {
                                *native.preferences.borrow_mut() = value.clone();
                            }
                        }
                        if let Some(sessions) =
                            value.get_mut("sessions").and_then(Value::as_array_mut)
                        {
                            for item in sessions {
                                *item = self.observe_meeting(item.clone(), preference_revision)?;
                            }
                        }
                        if value["snapshot"].is_object() {
                            let original = value["snapshot"].clone();
                            let latest =
                                self.observe_meeting(original.clone(), preference_revision)?;
                            if latest["connection"]["id"] != original["connection"]["id"] {
                                return Err("stale_response".into());
                            }
                            value["snapshot"] = latest;
                        }
                        if value["version"].is_number()
                            && value["id"].is_string()
                            && value["allowed_actions"].is_array()
                        {
                            value = self.observe_meeting(value, preference_revision)?;
                        }
                        Ok(value)
                    }
                    Err(code) => {
                        let reason = code.rsplit(':').next().unwrap_or(&code);
                        if reason == "meeting_unauthorized"
                            && native.credentials.borrow()["token"] == auth["token"]
                        {
                            *native.credentials.borrow_mut() = Value::Null;
                        }
                        if method != "GET"
                            && !matches!(
                                reason,
                                "network" | "timeout" | "internal_error" | "credential_unavailable"
                            )
                        {
                            self.finish_meeting_write(&path, key.as_deref());
                        }
                        Err(if reason == "meeting_unauthorized" {
                            "http:401:authentication_required".into()
                        } else {
                            code
                        })
                    }
                }
            }
            _ => Err("unknown_command".into()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_routes_do_not_allow_credential_destinations() {
        for path in [
            "//evil.test/api/v1/preferences",
            "/rtc/sessions/../auth",
            "/api/v1/native/session",
            "/api/v1/preferences?token=x",
            "/rtc/sessions/%2e%2e/me",
            "/api/v1/%64irectory/users?query=alice",
            "/api/v1/directory/%75sers?query=alice",
            "/api/v1/directory/users?token=%E5%BC%A0",
        ] {
            assert!(route(path, "GET").is_err(), "{path}");
        }
        assert_eq!(
            route(
                "/rtc/sessions/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/invitations",
                "POST"
            )
            .unwrap(),
            "/api/v1/meetings/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/invite"
        );
    }

    #[test]
    fn directory_routes_preserve_search_queries() {
        for path in [
            "/api/v1/directory/users?query=alice",
            "/api/v1/directory/users?keyword=/rtc/preferences/invitations",
            "/api/v1/directory/users?keyword=%E5%BC%A0",
            "/api/v1/directory/groups?query=Alice%20%26%20Bob%2FQA%3F",
            "/api/v1/directory/users?query=%E5%BC%A0&cursor=a%2Fb%3D&limit=20&offset=0",
        ] {
            assert_eq!(route(path, "GET").unwrap(), path);
            assert!(route(path, "POST").is_err(), "{path}");
        }
    }
}
