use super::*;

// 仅映射允许交给管理界面的字段。普通 GET 也会收到 connection_secret，不能原样返回。
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct ManagedApp {
    id: String,
    name: String,
    description: String,
    avatar: String,
    visibility: String,
    user_ids: Vec<String>,
    enabled: bool,
    connection_status: String,
    created_at: String,
    updated_at: String,
}
fn visibility(s: &str) -> bool {
    matches!(s, "creator" | "public" | "restricted")
}
impl ManagedApp {
    fn parse(raw: Value, expected: Option<&str>) -> Result<Self> {
        let app: Self = serde_json::from_value(raw).map_err(|_| "bad_response")?;
        if uuid(&app.id).is_err()
            || expected.is_some_and(|id| id != app.id)
            || app.name.trim().is_empty()
            || !visibility(&app.visibility)
            || app.user_ids.iter().any(|v| uuid(v).is_err())
            || !matches!(
                app.connection_status.as_str(),
                "disabled" | "online" | "offline"
            )
            || app.enabled == (app.connection_status == "disabled")
            || app.created_at.is_empty()
            || app.updated_at.is_empty()
        {
            return Err("bad_response".into());
        }
        Ok(app)
    }
}
fn secret(data: &Value) -> Result<&str> {
    data["connection_secret"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 1024 && s.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or_else(|| "bad_response".into())
}
fn changes(input: &Value, owner: &str, create: bool) -> Result {
    let fields = input.as_object().ok_or("invalid_arguments")?;
    if fields.is_empty()
        || fields.keys().any(|k| {
            !matches!(
                k.as_str(),
                "name" | "description" | "visibility" | "userIds"
            )
        })
    {
        return Err("invalid_arguments".into());
    }
    let mut out = json!({});
    if create || fields.contains_key("name") {
        let name = input["name"].as_str().ok_or("invalid_app_name")?.trim();
        if name.is_empty() || name.chars().count() > 120 {
            return Err("invalid_app_name".into());
        }
        out["name"] = json!(name);
    }
    if let Some(raw) = input.get("description") {
        let description = raw.as_str().ok_or("invalid_app_description")?.trim();
        if description.chars().count() > 2000 {
            return Err("invalid_app_description".into());
        }
        out["description"] = json!(description);
    }
    if create || fields.contains_key("visibility") {
        let scope = match input.get("visibility") {
            None => "creator",
            Some(v) => v.as_str().ok_or("invalid_app_visibility")?.trim(),
        };
        if !visibility(scope) {
            return Err("invalid_app_visibility".into());
        }
        out["visibility"] = json!(scope);
    }
    // PATCH 省略授权名单表示保留；显式空数组表示清除。创建者不需要给自己授权。
    if let Some(raw) = input.get("userIds") {
        let ids = raw
            .as_array()
            .filter(|v| v.len() <= 500)
            .ok_or("invalid_app_users")?;
        let mut unique = std::collections::BTreeSet::new();
        for v in ids {
            let uid = uuid(v.as_str().ok_or("invalid_app_users")?.trim())
                .map_err(|_| "invalid_app_users")?;
            if uid != owner {
                unique.insert(uid);
            }
        }
        if out["visibility"].is_string() && out["visibility"] != "restricted" {
            unique.clear();
        }
        out["user_ids"] = json!(unique);
    }
    Ok(out)
}

impl Client {
    pub(crate) async fn manage_app(&self, op: &str, a: &Value) -> Result {
        // 同一账号的管理请求串行，避免重置后又返回上一次查询的旧密钥。
        let _serial = self.app_edits.lock().await;
        if !self.online.get() {
            return Err("offline".into());
        }
        if op == "apps.listOwned" {
            let mut data = self
                .http("GET", "/apps", Value::Null, self.priority)
                .await?;
            let rows = data["apps"].as_array_mut().ok_or("bad_response")?;
            let mut seen = HashSet::new();
            for item in rows {
                let app = ManagedApp::parse(item.take(), None)?;
                if !seen.insert(app.id.clone()) {
                    return Err("bad_response".into());
                }
                *item = json!(app);
            }
            return Ok(data["apps"].take());
        }
        let uid = if op == "apps.create" {
            None
        } else {
            Some(id(a, "appId")?)
        };
        let base = uid
            .as_ref()
            .map_or_else(|| "/apps".to_owned(), |v| format!("/apps/{v}"));
        let mut data = match op {
            "apps.get" | "apps.credentials" => {
                self.http("GET", &base, Value::Null, self.priority).await?
            }
            "apps.create" | "apps.update" => {
                let create = op == "apps.create";
                let body = changes(&a["input"], &self.account.borrow(), create)?;
                self.http(
                    if create { "POST" } else { "PATCH" },
                    &base,
                    body,
                    self.priority,
                )
                .await?
            }
            "apps.setEnabled" => {
                let action = if a["enabled"].as_bool().ok_or("invalid_enabled")? {
                    "enable"
                } else {
                    "disable"
                };
                self.http(
                    "POST",
                    &format!("{base}/{action}"),
                    json!({}),
                    self.priority,
                )
                .await?
            }
            "apps.regenerateSecret" => {
                self.http(
                    "POST",
                    &format!("{base}/secret/regenerate"),
                    json!({}),
                    self.priority,
                )
                .await?
            }
            "apps.uploadAvatar" => self.post_avatar(&format!("{base}/avatar"), a).await?,
            "apps.delete" => {
                self.http("DELETE", &base, Value::Null, self.priority)
                    .await?;
                let app_id = uid.as_deref().ok_or("invalid_id")?;
                let pending = self.finish_app(op, app_id, None).await;
                return Ok(json!({"id":app_id,"syncPending":pending}));
            }
            _ => return Err("unknown_method".into()),
        };
        let app = ManagedApp::parse(data["app"].take(), uid.as_deref())?;
        if op == "apps.get" {
            return Ok(json!(app));
        }
        if op == "apps.setEnabled" && a["enabled"] != app.enabled {
            return Err("bad_response".into());
        }
        let mut reply = json!({"app":app});
        if matches!(
            op,
            "apps.credentials" | "apps.create" | "apps.regenerateSecret"
        ) {
            reply["connectionSecret"] = json!(secret(&data)?);
        }
        if op != "apps.credentials" {
            let card = app.enabled.then(|| {
                json!({
                    "name":app.name, "description":app.description, "avatar":app.avatar,
                    "creator_user_id":*self.account.borrow()
                })
            });
            reply["syncPending"] = json!(self.finish_app(op, &app.id, card).await);
        }
        Ok(reply)
    }
    async fn finish_app(&self, op: &str, app_id: &str, card: Option<Value>) -> bool {
        // 服务端已确认；本地错误只报告需校准，不能重放创建或密钥重置。
        let result = self.save_owned_app(app_id, card).await;
        if let Err(code) = &result {
            self.emit(
                "sync.failed",
                json!({"scope":"apps","id":app_id,"code":code}),
            );
        }
        self.emit(
            "app.changed",
            json!({"appId":app_id,"operation":op,"syncPending":result.is_err()}),
        );
        result.is_err()
    }
}
