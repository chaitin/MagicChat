use super::*;

fn compact(raw: &str, limit: usize) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in raw.chars().take(limit * 4) {
        if c.is_whitespace() || c.is_control() {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.push(c);
    }
    out.chars().take(limit).collect::<String>().trim().into()
}

fn body_text(body: &Value) -> (&'static str, &str) {
    let (label, field) = match body["type"].as_str() {
        Some("text" | "markdown") => ("", "content"),
        Some("choice") => ("[选择]", "content"),
        Some("image") => ("[图片]", "caption"),
        Some("video") => ("[视频]", "caption"),
        Some("file") => ("[文件]", "name"),
        Some("voice") => ("[语音]", "transcript"),
        Some("link") => ("[链接]", "title"),
        Some("card") => ("[卡片]", "title"),
        Some("chart") => ("[图表]", "title"),
        Some("forward_bundle") => return ("[聊天记录]", ""),
        _ => return ("收到一条新消息", ""),
    };
    (label, body[field].as_str().unwrap_or_default())
}

impl Client {
    pub(crate) fn set_notifications_enabled(&self, a: &Value) -> Result {
        self.live
            .notifications_disabled
            .set(!a["enabled"].as_bool().ok_or("invalid_enabled")?);
        Ok(Value::Null)
    }
    // 只读取已提交的资料，不能为通知补拉整个通讯录，也不把原始 ID 当作昵称。
    fn summary(&self, body: &Value) -> (String, bool) {
        let (prefix, mut rest) = body_text(body);
        let mut out = prefix.to_owned();
        if !prefix.is_empty() {
            out.push(' ')
        }
        let mut mentioned = false;
        while let Some(i) = rest.find('{') {
            if out.len() < 1024 {
                out.extend(rest[..i].chars().take(512));
            }
            let raw = &rest[i..];
            rest = &raw[1..];
            let Some((tail, end)) = raw
                .strip_prefix("{(@")
                .map(|s| (s, ")}"))
                .or_else(|| raw.strip_prefix("{{@").map(|s| (s, "}}")))
            else {
                if out.len() < 1024 {
                    out.push('{')
                }
                continue;
            };
            let Some(j) = tail
                .as_bytes()
                .windows(2)
                .take(44)
                .position(|b| b == end.as_bytes())
            else {
                if out.len() < 1024 {
                    out.push('{')
                }
                continue;
            };
            let target = &tail[..j];
            let (ty, uid) = target.split_once('/').unwrap_or(("user", target));
            let all = ty == "user" && uid == "all";
            if !all && (!matches!(ty, "user" | "app") || uuid(uid).is_err()) {
                if out.len() < 1024 {
                    out.push('{')
                }
                continue;
            }
            rest = &tail[j + 2..];
            mentioned |= all || (ty == "user" && uid.eq_ignore_ascii_case(&self.account.borrow()));
            if out.len() < 1024 {
                let name = if all {
                    "所有人".into()
                } else {
                    self.notification_name(ty, uid).unwrap_or_else(|| {
                        if ty == "user" {
                            "用户".into()
                        } else {
                            "应用".into()
                        }
                    })
                };
                out.push('@');
                out.push_str(&name);
            }
        }
        if out.len() < 1024 {
            out.extend(rest.chars().take(512));
        }
        let summary = compact(&out, 120);
        (
            if summary.is_empty() {
                "收到一条新消息".into()
            } else {
                summary
            },
            mentioned,
        )
    }
    pub(super) fn notify_incoming(&self, cid: &str, row: &Value) {
        let Ok(state) = self.state(cid) else { return };
        let sender = &row["sender"];
        let Some(ty @ ("user" | "app")) = sender["type"].as_str() else {
            return;
        };
        let Ok(uid) = id(sender, "id") else { return };
        if !self.ready.get()
            || !self.live.connected.get()
            || self.live.notifications_disabled.get()
            || state["muted"] == true
            || state["hidden"] == true
            || state["archived"] == true
            || (state["type"] == "topic" && state["participating"] != true)
            || (ty == "user" && uid == *self.account.borrow())
            || !row["revoked_at"].is_null()
            || matches!(
                row["body"]["type"].as_str(),
                Some("system_event" | "revoked") | None
            )
            || row["seq"].as_i64() <= Some(reads::effective(&state))
        {
            return;
        }
        let label = self
            .notification_name(ty, &uid)
            .or_else(|| {
                ["nickname", "name"].iter().find_map(|k| {
                    sender[*k]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_owned)
                })
            })
            .unwrap_or_else(|| "未知用户".into());
        let (summary, mentioned) = self.summary(&row["body"]);
        let profile = self.profiles.borrow().linked_profile(sender);
        self.emit(
            "notification.incoming",
            json!({
                "userId":*self.account.borrow(),"conversationId":cid,"messageId":row["id"],
                "sender":compact(&label,64),"senderType":ty,"senderId":uid,"senderProfile":profile,
                "summary":summary,"mentioned":mentioned
            }),
        );
    }
}
