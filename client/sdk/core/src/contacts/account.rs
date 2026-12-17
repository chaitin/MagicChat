use super::*;
use model::Profile;

fn changes(a: &Value) -> Result {
    let mut out = json!({});
    if let Some(n) = a.get("nickname") {
        let value = n.as_str().ok_or("invalid_nickname")?.trim();
        if value.chars().count() > 256 {
            return Err("invalid_nickname".into());
        }
        out["nickname"] = json!(value);
    }
    if let Some(v) = a.get("avatar") {
        let path = v.as_str().ok_or("invalid_avatar")?;
        let slot = path
            .strip_prefix("/assets/avatars/builtin/")
            .and_then(|s| s.strip_suffix(".webp"))
            .ok_or("invalid_avatar")?;
        if slot.len() != 2
            || !slot.bytes().all(|b| b.is_ascii_digit())
            || !matches!(slot.parse::<u8>(), Ok(1..=64))
        {
            return Err("invalid_avatar".into());
        }
        out["avatar"] = json!(path);
    }
    if out.as_object().unwrap().is_empty() {
        return Err("invalid_profile".into());
    }
    Ok(out)
}

impl Client {
    pub(crate) async fn account_profile(&self, op: &str, a: &Value, p: usize) -> Result {
        // 本人资料响应不带实体版本。串行受理本账号的读写，避免旧 /me 晚于新修改返回。
        let _serial = self.profile_edits.lock().await;
        if !self.online.get() && op != "account.verify" {
            return Err("offline".into());
        }
        let data = match op {
            "account.verify" => {
                // 交接阶段只允许这一个固定身份查询，不开启业务联网周期。
                let raw = self
                    .io("http", json!({"method":"GET","path":"/me"}))
                    .await?;
                runtime::response_data(raw)?
            }
            "account.me" => self.http("GET", "/me", Value::Null, p).await?,
            "account.update" => self.http("PATCH", "/me", changes(a)?, p).await?,
            "account.avatar" => self.post_avatar("/me/avatar", a).await?,
            _ => return Err("unknown_method".into()),
        };
        let user = &data["user"];
        let uid = id(user, "id")?;
        if uid != *self.account.borrow() {
            self.expire();
            return Err("account_mismatch".into());
        }
        let mut result = json!({"id":uid});
        for field in ["name", "email", "phone", "nickname", "avatar"] {
            result[field] = json!(user[field].as_str().unwrap_or_default());
        }
        if matches!(op, "account.update" | "account.avatar") {
            // 写请求已经成功。缓存写入失败不可重放头像上传，单独通知宿主处理。
            if let Err(code) = self.save_me(Id::parse(&uid)?, &result).await {
                self.emit(
                    "sync.failed",
                    json!({"scope":"account","id":uid,"code":code}),
                );
            }
            self.emit("account.changed", result.clone());
        }
        Ok(result)
    }
    async fn save_me(&self, uid: Id, user: &Value) -> Result<()> {
        let _guard = self.writer().await;
        let key = ("users", uid);
        let mut data = user.clone();
        data["version"] = json!(self
            .profiles
            .borrow()
            .cache
            .get(&key)
            .map_or(0, |v| v.version));
        let profile = Profile::parse("users", &data)?;
        let mut writes = vec![];
        profile.save("users", uid, self.now.get(), &mut writes);
        let committed = self.db(writes, true).await;
        self.avatar_source_changed(key, profile.avatar.as_deref());
        let mut profiles = self.profiles.borrow_mut();
        profiles.confirm_account(uid, profile);
        drop(profiles);
        self.emit(
            "profiles.changed",
            json!({"kind":"users","ids":[uid],"removed":[]}),
        );
        committed.map(|_| ())
    }
}

#[test]
fn builtin_and_nickname() {
    assert_eq!(
        changes(&json!({"nickname":"  甲  "})).unwrap(),
        json!({"nickname":"甲"})
    );
    assert!(changes(&json!({})).is_err());
    for index in ["00", "1", "65", "+1", "../01"] {
        assert!(
            changes(&json!({"avatar":format!("/assets/avatars/builtin/{index}.webp")})).is_err()
        )
    }
}
