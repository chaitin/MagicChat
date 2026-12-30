use super::*;
use std::cmp::Reverse;

// 服务端时间是 RFC3339，既有 Z 也有带时区偏移的时间，不能直接按字符串排序。
pub(crate) fn instant(v: &Value) -> Option<i64> {
    let s = v.as_str()?;
    let num = |a, b| s.get(a..b)?.parse::<i64>().ok();
    let mut y = num(0, 4)?;
    let m = num(5, 7)?;
    let d = num(8, 10)?;
    let h = num(11, 13)?;
    let min = num(14, 16)?;
    let sec = num(17, 19)?;
    let tail = s.get(19..)?;
    let end = tail.find(['Z', '-', '+'])?;
    let tz = tail.get(end..)?;
    let offset = if tz == "Z" {
        0
    } else {
        let a = 19 + end;
        (num(a + 1, a + 3)? * 60 + num(a + 4, a + 6)?) * if tz.starts_with('-') { -1 } else { 1 }
    };
    let fraction = tail.get(..end)?.trim_start_matches('.');
    let mut ms = 0;
    for c in fraction.chars().chain(std::iter::repeat('0')).take(3) {
        ms = ms * 10 + c.to_digit(10)? as i64;
    }
    // 以三月为年初的公历日数，平移到 Unix 纪元。
    if m <= 2 {
        y -= 1;
    }
    let days = y * 365 + y / 4 - y / 100
        + y / 400
        + (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5
        + d
        - 719469;
    Some((((days * 24 + h) * 60 + min - offset) * 60 + sec) * 1000 + ms)
}
fn activity(v: &Value) -> i64 {
    instant(&v["last_message_at"])
        .or_else(|| instant(&v["created_at"]))
        .unwrap_or(0)
}
fn unread(v: &Value) -> i64 {
    if v["type"] == "topic" && v["participating"] != true {
        return 0;
    }
    (v["last_message_seq"].as_i64().unwrap_or(0) - reads::effective(v)).max(0)
}
fn mentioned(v: &Value) -> bool {
    unread(v) > 0 && v["last_mentioned_seq"].as_i64() > Some(reads::effective(v))
}
impl Client {
    pub(super) fn visible_ids(&self, a: &Value) -> Result<Vec<String>> {
        let store = self.conversations.borrow();
        if let Some(s) = a["id"].as_str() {
            let cid = uuid(s)?;
            return Ok(store
                .data
                .contains_key(&cid)
                .then_some(cid)
                .into_iter()
                .collect());
        }
        let mut roots = vec![];
        let mut topics: HashMap<&str, Vec<&String>> = HashMap::new();
        let mut orphans = vec![];
        for (cid, v) in &store.data {
            if v["hidden"] == true && a["includeHidden"] != true {
                continue;
            }
            if let Some(parent) = a["parentId"].as_str() {
                if v["parent_conversation_id"] == parent {
                    orphans.push(cid)
                }
                continue;
            }
            if v["type"] != "topic" {
                roots.push(cid);
                continue;
            }
            // 只做父子排序；是否展示某个话题由平台依据返回的业务状态决定。
            let parent = v["parent_conversation_id"].as_str().unwrap_or_default();
            if store
                .data
                .get(parent)
                .is_some_and(|p| p["hidden"] != true || a["includeHidden"] == true)
            {
                topics.entry(parent).or_default().push(cid)
            } else {
                orphans.push(cid)
            }
        }
        let rank = |id: &&String| (Reverse(activity(&store.data[*id])), (*id).clone());
        for list in topics.values_mut() {
            list.sort_by_cached_key(rank)
        }
        roots.sort_by_cached_key(|id| {
            let v = &store.data[*id];
            let time = topics
                .get(id.as_str())
                .and_then(|t| t.first())
                .map(|i| activity(&store.data[*i]))
                .unwrap_or(0)
                .max(activity(v));
            (
                v["is_builtin_assistant"] != true,
                v["pinned"] != true,
                Reverse(time),
                (*id).clone(),
            )
        });
        orphans.sort_by_cached_key(rank);
        let mut order = vec![];
        for parent in roots {
            order.push(parent);
            if let Some(children) = topics.remove(parent.as_str()) {
                order.extend(children)
            }
        }
        order.extend(orphans);
        Ok(order
            .into_iter()
            .skip(a["offset"].as_u64().unwrap_or(0) as usize)
            .take(a["limit"].as_u64().unwrap_or(u32::MAX as u64) as usize)
            .cloned()
            .collect())
    }
    pub(crate) fn unread_summary(&self) -> Result {
        let mut total = 0;
        let mut unmuted = 0;
        let mut conversations = 0;
        let mut mentions = 0;
        for v in self.conversations.borrow().data.values() {
            if v["hidden"] == true || v["archived"] == true {
                continue;
            }
            let n = unread(v);
            total += n;
            if v["muted"] != true {
                unmuted += n
            }
            conversations += i64::from(n > 0);
            mentions += i64::from(mentioned(v));
        }
        Ok(
            json!({"total":total,"unmuted":unmuted,"conversations":conversations,"mentioned":mentions}),
        )
    }
}
pub(super) fn read_view(v: &Value, profiles: &contacts::Profiles) -> Value {
    let mut out = v.clone();
    if let Some(last) = out.get_mut("lastMessage").and_then(Value::as_object_mut) {
        let mut mentions = Vec::new();
        let summary = messages::conversation_summary(&v["lastMessage"], |kind, uid| {
            let id = uid.to_ascii_lowercase();
            if !mentions.contains(&id) {
                mentions.push(id);
            }
            profiles.mention_name(kind, uid)
        });
        if !mentions.is_empty() {
            last.insert("mentionIds".into(), json!(mentions));
        }
        let summary = Value::String(summary);
        last.remove("body");
        last.insert("summary".into(), summary.clone());
        out["summary"] = summary;
    }
    out["lastReadSeq"] = json!(reads::effective(v));
    out["confirmedReadSeq"] = json!(v["last_read_seq"].as_i64().unwrap_or(0));
    out["lastMessageSeq"] = v["last_message_seq"].clone();
    out["unreadCount"] = json!(unread(v));
    out["mentioned"] = json!(mentioned(v));
    out["readPending"] = json!(v["pending_read_seq"].is_number());
    out
}
#[test]
fn sticker_preview_keeps_server_summary_until_revoked() {
    let profiles = contacts::Profiles::default();
    let mut state = json!({});
    let mut msg = json!({"id":"m", "body":{"type":"sticker","sticker_id":"builtin:0002"}});
    set_preview(&mut state, &msg);
    assert_eq!(read_view(&state, &profiles)["summary"], "[表情]");
    msg["summary"] = json!("[表情] 收到 {(@user/all)}");
    set_preview(&mut state, &msg);
    let view = read_view(&state, &profiles);
    assert_eq!(view["lastMessage"]["summary"], msg["summary"]);
    assert_eq!(view["summary"], messages::format_message_summary(&msg));
    assert!(view["lastMessage"].get("mentionIds").is_none());
    msg["revoked_at"] = json!("now");
    set_preview(&mut state, &msg);
    assert!(state["lastMessage"].get("summary").is_none());
    assert_eq!(read_view(&state, &profiles)["summary"], "该消息已被撤回");
    assert_eq!(messages::format_message_summary(&msg), "该消息已被撤回");
}

#[test]
fn summaries_are_derived_without_storing_rendered_text() {
    let mut state = json!({"summary":"system_event"});
    let mut msg = json!({"id":"m", "body":{"type":"system_event", "event":"group_members_invited",
        "inviter":{"display_name":"张三"}, "invitees":[{"display_name":"李四"},{"display_name":"王五"}]}});
    set_preview(&mut state, &msg);
    assert!(state.get("summary").is_none());
    assert!(state["lastMessage"].get("summary").is_none());
    let profiles = contacts::Profiles::default();
    let view = read_view(&state, &profiles);
    assert_eq!(
        view["lastMessage"]["summary"],
        "张三 邀请 李四、王五 加入群聊"
    );
    assert!(view["lastMessage"].get("body").is_none());
    let original = msg.clone();
    msg["revoked_at"] = json!("now");
    set_preview(&mut state, &msg);
    set_preview(&mut state, &original);
    assert!(state["lastMessage"].get("body").is_none());
    assert_eq!(read_view(&state, &profiles)["summary"], "该消息已被撤回");
}

#[test]
fn timestamps() {
    assert_eq!(instant(&json!("1970-01-01T08:00:00.001+08:00")), Some(1));
    assert_eq!(instant(&json!("2024-03-01T00:00:00Z")), Some(1709251200000));
}
