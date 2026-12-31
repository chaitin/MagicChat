//! Account-scoped integration rules. Editors and media I/O belong to the host;
//! configuration, routing, session credentials and late-result fences live here.
use super::*;
use url::Url;
mod controller;
mod meetings;
mod push;
mod presence;

#[derive(Default)]
pub(crate) struct Integrations {
    pub(crate) target: RefCell<Value>,
    epoch: Cell<u64>,
    pub(crate) foreground: Cell<bool>,
    watching: Cell<bool>,
    refresh: Mutex<()>,
    snapshot: RefCell<Value>,
    native: meetings::Native,
    presence: presence::Presence,
    controller: controller::Controller,
}

fn origin(raw: &str) -> Result<String> {
    let url = Url::parse(raw).map_err(|_| "invalid_origin")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid_origin".into());
    }
    Ok(url.origin().ascii_serialization())
}
fn parse_documents(raw: &Value) -> Result {
    let mut value = raw.clone();
    let base = Url::parse(text(raw, "url")?.as_str()).map_err(|_| "invalid_documents")?;
    let origins = array(&raw["origins"])?
        .iter()
        .map(|v| origin(v.as_str().ok_or("invalid_origin")?))
        .collect::<Result<Vec<_>>>()?;
    if base.path() != "/studio/"
        || base.query().is_some()
        || base.fragment().is_some()
        || !base.username().is_empty()
        || base.password().is_some()
        || !origins.contains(&base.origin().ascii_serialization())
    {
        return Err("invalid_documents".into());
    }
    value["url"] = json!(base.as_str());
    value["identity_origin"] = json!(origin(&text(raw, "identity_origin")?)?);
    value["origins"] = json!(origins);
    if let Some(ids) = raw.get("integrations") {
        for item in array(ids)? {
            integration_id(item.as_str().ok_or("invalid_integration")?)?;
        }
    }
    if let Some(providers) = raw.get("login_providers") {
        let mut normalized = Vec::new();
        for provider in array(providers)? {
            let key = text(provider, "key")?;
            integration_id(&key)?;
            normalized.push(json!({"key":key,"origin":origin(&text(provider,"origin")?)?}));
        }
        value["login_providers"] = json!(normalized);
    }
    if value["test_cross_site_login"] != true {
        value
            .as_object_mut()
            .ok_or("invalid_documents")?
            .remove("test_cross_site_login");
    }

    Ok(value)
}
fn integration_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 120
        || matches!(value, "." | "..")
        || value
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "/\\?#".contains(c))
    {
        return Err("invalid_integration".into());
    }
    Ok(())
}
fn document_url(config: &Value, input: &Value) -> Result<String> {
    let mut url = Url::parse(&text(config, "url")?).map_err(|_| "invalid_documents")?;
    if let Some(integration) = input.get("integrationId") {
        let integration = integration.as_str().ok_or("invalid_integration")?;
        integration_id(integration)?;
        if !array(&config["integrations"])?
            .iter()
            .any(|id| id == integration)
        {
            return Err("integration_disabled".into());
        }
        let resource = text(input, "resourceId")?;
        if resource.len() > 128
            || !resource
                .bytes()
                .enumerate()
                .all(|(i, b)| b.is_ascii_alphanumeric() || (i > 0 && matches!(b, b'_' | b'-')))
        {
            return Err("invalid_resource".into());
        }
        url.set_path(&format!("/studio/docs/{resource}"));
    } else if input.get("resourceId").is_some() {
        return Err("invalid_resource".into());
    }
    Ok(url.into())
}
fn parse_launch(raw: &Value) -> Result {
    let enabled = raw["enabled"].as_bool().ok_or("invalid_meeting_config")?;
    if !enabled {
        return Ok(json!({"enabled":false,"url":"","identity_origin":""}));
    }
    Ok(
        json!({"enabled":true,"url":origin(&text(raw,"url")?)?,"identity_origin":origin(&text(raw,"identity_origin")?)?}),
    )
}
fn meeting_url(config: &Value, a: &Value) -> Result<String> {
    if config["enabled"] != true {
        return Err("meeting_disabled".into());
    }
    let path = a["path"].as_str().unwrap_or("/");
    if path != "/" && path != "/calls/new" {
        uuid(
            path.strip_prefix("/meetings/")
                .ok_or("invalid_meeting_path")?,
        )?;
    }
    if path == "/calls/new" {
        uuid(
            a["params"]["conversation_id"]
                .as_str()
                .ok_or("invalid_meeting_params")?,
        )?;
        if a["params"]["media_mode"]
            .as_str()
            .is_some_and(|mode| mode != "audio")
            || !a["params"]["settings"].is_null()
        {
            return Err("invalid_meeting_params".into());
        }
    }
    let mut url = Url::parse(&format!("{}{}", text(config, "url")?, path))
        .map_err(|_| "invalid_meeting_path")?;
    if let Some(params) = a.get("params") {
        for (key, value) in params.as_object().ok_or("invalid_meeting_params")? {
            let value = value.as_str().ok_or("invalid_meeting_params")?;
            match key.as_str() {
                "conversation_id" => {
                    uuid(value)?;
                }
                "account_id" if path == "/calls/new" => {
                    uuid(value)?;
                }
                "media_mode" if matches!(value, "audio" | "video") => {}
                "action" if path == "/" && matches!(value, "schedule" | "join") => {}
                "settings" if value == "1" => {}
                _ => return Err("invalid_meeting_params".into()),
            }
            url.query_pairs_mut().append_pair(key, value);
        }
    }
    Ok(url.into())
}

impl Client {
    // Existing clients can adopt the integration core without opening a second
    // IM database, websocket or refresh owner. Their authenticated transport is
    // a Host capability. A fully adopted Client uses these exact same methods.
    pub(crate) fn start_integrations(&self, a: &Value) -> Result {
        if !self.account.borrow().is_empty() {
            return Err("already_started".into());
        }
        *self.account.borrow_mut() = id(a, "userId")?;
        let server = text(a, "serverUrl")?;
        let url = Url::parse(&server).map_err(|_| "invalid_origin")?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("invalid_origin".into());
        }
        *self.integrations.target.borrow_mut() = a.clone();
        self.integrations.foreground.set(true);
        self.ready.set(true);
        self.online.set(true);
        Ok(Value::Null)
    }
    async fn integration_request(
        &self,
        method: &str,
        path: &str,
        body: Value,
        raw: bool,
    ) -> Result {
        let epoch = self.integrations.epoch.get();
        let value = self
            .io(
                "integration",
                json!({"action":"chat","method":method,"path":path,"body":body,"raw":raw}),
            )
            .await?;
        if epoch != self.integrations.epoch.get() || !self.ready.get() {
            return Err("closed".into());
        }

        Ok(value)
    }
    async fn refresh_integrations(&self) -> Result {
        let _lock = self.integrations.refresh.lock().await;
        let info = self
            .integration_request("GET", "/info", Value::Null, false)
            .await?;
        let meeting = self
            .integration_request("GET", "/rtc/launch", Value::Null, false)
            .await;
        let mut snapshot = json!({"documentsEnabled":info["documents_enabled"]==true});
        match meeting {
            Ok(raw) => snapshot["meetings"] = parse_launch(&raw)?,
            Err(code) => snapshot["meetingError"] = json!(code),
        }
        *self.integrations.snapshot.borrow_mut() = snapshot.clone();
        self.invalidate_call_configuration();
        self.browser_presence_configuration_changed();
        self.emit("integrations.changed", snapshot.clone());
        Ok(snapshot)
    }
    async fn bootstrap_identity(&self, a: &Value) -> Result {
        let authorize = text(a, "authorizeUrl")?;
        let url = Url::parse(&authorize).map_err(|_| "invalid_authorize")?;
        let transaction = text(a, "transaction")?;
        let issuer = origin(&text(a, "issuer")?)?;
        if url.origin().ascii_serialization() != issuer
            || url.path() != "/oidc/authorize"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || transaction.is_empty()
            || transaction.len() > 256
        {
            return Err("invalid_authorize".into());
        }
        let value = self
            .integration_request(
                "POST",
                "/auth/oidc-bootstrap",
                json!({"authorize_url":authorize,"view_transaction":transaction}),
                true,
            )
            .await?;
        if text(&value, "code")?.is_empty() {
            return Err("bad_response".into());
        }
        let consume = Url::parse(&text(&value, "consume_url")?).map_err(|_| "bad_response")?;
        if consume.origin().ascii_serialization() != issuer
            || consume.path() != "/oidc/native-session"
            || consume.query().is_some()
            || consume.fragment().is_some()
            || !consume.username().is_empty()
            || consume.password().is_some()
        {
            return Err("bad_response".into());
        }
        Ok(value)
    }
    // Native document recovery keeps the provider's PKCE/browser transaction in
    // its original WebView. Consume the one-use handoff outside the browser so
    // no issuer cookie or iframe navigation to the issuer is required.
    async fn reauthenticate_document(&self, a: &Value) -> Result {
        let epoch = self.integrations.epoch.get();
        let config = parse_documents(
            &self
                .integration_request("GET", "/documents/workspace", Value::Null, false)
                .await?,
        )?;
        let issuer = text(&config, "identity_origin")?;
        let authorize = text(a, "authorizeUrl")?;
        let url = Url::parse(&authorize).map_err(|_| "invalid_authorize")?;
        let mut query = std::collections::HashMap::new();
        for (key, value) in url.query_pairs() {
            if query.insert(key.to_string(), value.to_string()).is_some() {
                return Err("invalid_authorize".into());
            }
        }
        let callback = query.get("redirect_uri").ok_or("invalid_authorize")?;
        let mut callback = Url::parse(callback).map_err(|_| "invalid_authorize")?;
        let state = query
            .get("state")
            .filter(|s| !s.is_empty())
            .ok_or("invalid_authorize")?;
        let client = query.get("client_id").ok_or("invalid_authorize")?;
        if url.origin().ascii_serialization() != issuer
            || url.path() != "/oidc/authorize"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || !array(&config["integrations"])?
                .iter()
                .any(|id| id == client)
            || !array(&config["origins"])?
                .iter()
                .any(|o| o == &callback.origin().ascii_serialization())
            || !callback.username().is_empty()
            || callback.password().is_some()
            || callback.path() != "/studio/auth/callback"
            || callback.query().is_some()
            || callback.fragment().is_some()
            || query
                .get("prompt")
                .is_some_and(|p| p != "none" && !p.is_empty())
            || query.contains_key("max_age")
        {
            return Err("invalid_authorize".into());
        }
        let transaction = text(a, "transaction")?;
        let grant = self
            .bootstrap_identity(
                &json!({"authorizeUrl":authorize,"transaction":transaction,"issuer":issuer}),
            )
            .await?;
        if epoch != self.integrations.epoch.get() || !self.ready.get() {
            return Err("closed".into());
        }
        let code = self
            .io(
                "integration",
                json!({
                    "action":"external", "url":format!("{issuer}/oidc/native-code"),
                    "method":"POST", "headers":{}, "form":true,
                    "body":{"code":text(&grant,"code")?,"view_transaction":transaction}
                }),
            )
            .await?;
        if epoch != self.integrations.epoch.get() || !self.ready.get() {
            return Err("closed".into());
        }
        if code["state"] != *state {
            return Err("invalid_authorize".into());
        }
        let authorization_code = text(&code, "code")?;
        if authorization_code.is_empty() {
            return Err("bad_response".into());
        }
        callback
            .query_pairs_mut()
            .append_pair("code", &authorization_code)
            .append_pair("state", state);
        Ok(json!({"callbackUrl":callback.as_str()}))
    }
    pub(crate) async fn integration_call(&self, op: &str, a: &Value) -> Result {
        match op {
            "integrations.close" => {
                // Invalidate every ordinary continuation before the first I/O.
                // Cleanup runs with its own capability and transport lifetime.
                self.ready.set(false);
                self.online.set(false);
                self.integrations
                    .epoch
                    .set(self.integrations.epoch.get() + 1);
                self.integrations.watching.set(false);
                self.browser_presence_call("stop").await?;
                *self.integrations.snapshot.borrow_mut() = Value::Null;
                let cleanup = Self {
                    state: self.state.clone(),
                    cleanup: true,
                };
                let args = json!({});
                let (media, native) = futures::join!(
                    cleanup.meeting_control("integrations.meetings.control.stop", &args),
                    cleanup.native_meeting_call("integrations.meetings.close", &args)
                );
                media?;
                native?;
                Ok(Value::Null)
            }
            "integrations.modules" => self.refresh_integrations().await,
            "integrations.foreground" => {
                self.integrations
                    .foreground
                    .set(a["foreground"].as_bool().ok_or("invalid_foreground")?);
                if a["foreground"] == true {
                    self.refresh_integrations().await?;
                }
                Ok(Value::Null)
            }
            "integrations.watch" => {
                if !self.integrations.watching.replace(true) {
                    let c = self.clone();
                    let epoch = self.integrations.epoch.get();
                    self.spawn(async move {
                        loop {
                            if !c.integrations.watching.get() || epoch != c.integrations.epoch.get()
                            {
                                break;
                            }
                            if c.integrations.foreground.get() {
                                if let Err(code) = c.refresh_integrations().await {
                                    c.emit("integrations.failed", json!({"code":code}));
                                }
                            }
                            if c.io("delay", json!(30000)).await.is_err() {
                                break;
                            }
                        }
                    });
                }
                Ok(self.integrations.snapshot.borrow().clone())
            }
            "integrations.documents.workspace" => parse_documents(
                &self
                    .integration_request("GET", "/documents/workspace", Value::Null, false)
                    .await?,
            ),
            "integrations.documents.open" => {
                let config = parse_documents(
                    &self
                        .integration_request("GET", "/documents/workspace", Value::Null, false)
                        .await?,
                )?;
                let url = document_url(&config, a)?;
                Ok(json!({"url":url,"workspace":config}))
            }
            "integrations.documents.reauthenticate" => self.reauthenticate_document(a).await,
            "integrations.meetings.presence.watch" => self.browser_presence_call("watch").await,
            "integrations.meetings.presence.refresh" => self.browser_presence_call("refresh").await,
            "integrations.meetings.presence.stop" => self.browser_presence_call("stop").await,
            "integrations.meetings.invalidate" => {
                self.invalidate_call();
                self.emit("meeting.invalidated", Value::Null);
                Ok(Value::Null)
            }
            "integrations.meetings.launch" => parse_launch(
                &self
                    .integration_request("GET", "/rtc/launch", Value::Null, false)
                    .await?,
            ),
            "integrations.meetings.open" => {
                let config = parse_launch(
                    &self
                        .integration_request("GET", "/rtc/launch", Value::Null, false)
                        .await?,
                )?;
                Ok(json!({"url":meeting_url(&config,a)?,"configuration":config}))
            }
            "integrations.identity.bootstrap" => self.bootstrap_identity(a).await,
            _ if op.starts_with("integrations.push.") => self.integration_push(op, a).await,
            _ if op.starts_with("integrations.meetings.control.") => {
                self.meeting_control(op, a).await
            }
            _ if op.starts_with("integrations.meetings.") => self.native_meeting_call(op, a).await,
            _ => Err("unknown_command".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn destinations_are_bounded() {
        let config = json!({"url":"https://docs.example/studio/","origins":["https://docs.example"],"identity_origin":"https://chat.example","integrations":["doc"]});
        let config = parse_documents(&config).unwrap();
        assert_eq!(
            document_url(&config, &json!({})).unwrap(),
            "https://docs.example/studio/"
        );
        assert!(document_url(
            &config,
            &json!({"integrationId":"other","resourceId":"a0000000-0000-4000-8000-000000000001"})
        )
        .is_err());
        for input in [
            "https://evil@docs.example",
            "javascript:alert(1)",
            "https://docs.example/path",
            "https://docs.example/?token=secret",
        ] {
            assert!(origin(input).is_err(), "{input}");
        }
        let launch=parse_launch(&json!({"url":"https://meet.example","enabled":true,"identity_origin":"https://chat.example"})).unwrap();
        assert!(meeting_url(&launch, &json!({"path":"//evil.example"})).is_err());
        assert!(meeting_url(&launch, &json!({"params":{"token":"secret"}})).is_err());
    }
}
