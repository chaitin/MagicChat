use super::*;
use contacts::{Id, LoadOptions};

fn member(v: &Value) -> Result<(&str, String)> {
    let kind = match v["type"].as_str() {
        Some("user") => "user",
        Some("app") => "app",
        _ => return Err("invalid_member".into()),
    };
    Ok((kind, id(v, "id")?))
}
impl Client {
    pub(crate) async fn group_command(&self, op: &str, a: &Value, p: usize) -> Result {
        let cid = id(a, "groupId")?;
        if !self.online.get() {
            return Err("offline".into());
        }
        let base = format!("/conversations/groups/{cid}");
        let (verb, path, body) = match op {
            "groups.join" => ("POST", format!("{base}/join"), json!({})),
            "groups.leave" => ("POST", format!("{base}/leave"), json!({})),
            "groups.dissolve" => ("DELETE", base, Value::Null),
            "groups.rename" | "groups.announcement" => {
                let name = op == "groups.rename";
                let field = if name { "name" } else { "announcement" };
                let value = a["value"].as_str().ok_or("invalid_value")?.trim();
                if (name && value.is_empty()) || value.chars().count() > if name { 50 } else { 200 }
                {
                    return Err("invalid_value".into());
                }
                ("PATCH", format!("{base}/{field}"), json!({(field):value}))
            }
            "groups.visibility" => {
                let visibility = match a["value"].as_str() {
                    Some("public") => "public",
                    Some("private") => "private",
                    _ => return Err("invalid_visibility".into()),
                };
                ("POST", format!("{base}/{visibility}"), json!({}))
            }
            "groups.add" => {
                let mut users = vec![];
                let mut apps = vec![];
                let mut seen = HashSet::new();
                for m in array(&a["members"])? {
                    let (ty, uid) = member(m)?;
                    if seen.insert((ty, uid.clone())) {
                        if ty == "user" {
                            users.push(uid)
                        } else {
                            apps.push(uid)
                        }
                    }
                }
                if seen.is_empty() {
                    return Err("invalid_member".into());
                }
                (
                    "POST",
                    format!("/conversations/{cid}/members"),
                    json!({"member_ids":users,"app_ids":apps}),
                )
            }
            "groups.remove" | "groups.role" => {
                let (kind, mid) = member(&a["member"])?;
                if op == "groups.remove" {
                    let prefix = if kind == "app" { "app/" } else { "" };
                    (
                        "DELETE",
                        format!("{base}/members/{prefix}{mid}"),
                        Value::Null,
                    )
                } else {
                    if !matches!(a["role"].as_str(), Some("admin" | "member")) {
                        return Err("invalid_role".into());
                    }
                    (
                        "PATCH",
                        format!("{base}/members/{kind}/{mid}/role"),
                        json!({"role":a["role"]}),
                    )
                }
            }
            "groups.avatar" => ("POST", format!("/conversations/{cid}/avatar"), Value::Null),
            _ => return Err("unknown_method".into()),
        };
        let response = if op == "groups.avatar" {
            self.post_avatar(&path, a).await
        } else {
            self.http(verb, &path, body, p).await
        };
        let data = match response {
            Ok(v) => v,
            Err(code) => {
                // 提交结果未知时只重新读取，不重放非幂等管理操作。
                if code == "network" {
                    self.dirty(cid.clone());
                    self.invalidate_group_card(&cid)?;
                }
                return Err(code);
            }
        };
        let leaving = matches!(op, "groups.leave" | "groups.dissolve");
        let returned = if leaving {
            &data["conversation_id"]
        } else {
            &data["conversation"]["id"]
        };
        if returned != &cid {
            return Err("bad_response".into());
        }
        self.finish_group(&cid, op, p).await
    }
    fn invalidate_group_card(&self, cid: &str) -> Result<()> {
        let uid = Id::parse(cid)?;
        self.profiles
            .borrow_mut()
            .invalidate_scope(self, "groups", &uid);
        Ok(())
    }
    pub(crate) async fn finish_group(&self, cid: &str, op: &str, p: usize) -> Result {
        let uid = Id::parse(cid)?;
        self.invalidate_group_card(cid)?;
        let leaving = matches!(op, "groups.leave" | "groups.dissolve");
        if leaving {
            self.members_revoked(&uid);
        }
        let result = async {
            let _lock = self.sync_lock.lock().await;
            if leaving {
                self.apply_states(vec![], vec![cid.to_owned()]).await?;
                if op == "groups.dissolve" {
                    self.set_group_entry(uid, None).await?;
                }
            } else {
                self.states(&[cid.to_owned()], p).await?;
                if self.state(cid)?["type"] != "group" {
                    return Err("conversation_unavailable".into());
                }
                // 旧请求已失效时只重读该项，不重放管理操作。
                if !self
                    .load_profile("groups", uid, p, LoadOptions::FULL)
                    .await?
                    && !self
                        .load_profile("groups", uid, p, LoadOptions::FULL)
                        .await?
                {
                    return Err("stale_profile".into());
                }
                let public = self.group_visibility(uid)?;
                self.set_group_entry(uid, Some(public)).await?;
            }
            Ok::<(), String>(())
        }
        .await;
        if let Err(code) = &result {
            self.emit("sync.failed", json!({"conversationId":cid,"code":code}));
            self.dirty(cid.to_string());
        }
        self.emit("group.changed", json!({"groupId":cid,"left":leaving}));
        Ok(json!({"id":cid,"syncPending":result.is_err()}))
    }
}
