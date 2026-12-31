use serde_json::{json, Value};

fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default().trim()
}

// 会话快照不是第二份历史记录：不复制附件、图表数据或嵌套转发正文。
pub(crate) fn preview_body(body: &Value) -> Value {
    let mut out = json!({"type":body["type"]});
    let fields: &[&str] = match string(&body["type"]) {
        "text" | "markdown" | "choice" => &["content", "content_type"],
        "file" => &["name"],
        "image" | "video" => &["caption", "caption_type"],
        "voice" => &["transcript"],
        "link" | "card" | "chart" => &["title"],
        "forward_bundle" => {
            out["items"] = json!([{"summary":body["items"][0]["summary"]}]);
            &["item_count"]
        }
        "system_event" => &[
            "event",
            "actor",
            "target",
            "inviter",
            "invitees",
            "role",
            "visibility",
            "name",
            "announcement",
        ],
        _ => &[],
    };
    for &field in fields {
        if let Some(value) = body.get(field) {
            out[field] = value.clone();
        }
    }
    out
}

fn system_event(b: &Value) -> Option<String> {
    let name = |v: &Value| {
        v["display_name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let event = b["event"].as_str()?;
    if event == "friendship_created" {
        return Some("你们已成为好友，现在可以开始聊天了".into());
    }
    if event == "group_members_invited" {
        let names = b["invitees"]
            .as_array()?
            .iter()
            .map(name)
            .collect::<Option<Vec<_>>>()?;
        if names.is_empty() {
            return None;
        }
        return Some(format!(
            "{} 邀请 {} 加入群聊",
            name(&b["inviter"])?,
            names.join("、")
        ));
    }
    let actor = name(&b["actor"])?;
    let target = || name(&b["target"]);
    Some(match event {
        "message_revoked" => format!("{actor} 撤回了一条消息"),
        "topic_closed" => format!("{actor} 已将话题关闭"),
        "group_avatar_updated" => format!("{actor} 修改了群头像"),
        "group_member_joined" => format!("{actor} 加入群聊"),
        "group_member_left" => format!("{actor} 已退出群聊"),
        "group_member_removed" => format!("{actor} 已将 {} 移出群聊", target()?),
        "group_name_updated" => format!("{actor} 修改群聊名称为 {}", b["name"].as_str()?.trim()),
        "group_member_role_updated" => match b["role"].as_str()? {
            "admin" => format!("{actor} 将 {} 设为管理员", target()?),
            "member" => format!("{actor} 取消了 {} 的管理员", target()?),
            _ => return None,
        },
        "group_visibility_changed" => match b["visibility"].as_str()? {
            "public" => format!("{actor} 将当前群设置为公开群"),
            "private" => format!("{actor} 将当前群设为私有群"),
            _ => return None,
        },
        "group_announcement_updated" => {
            if b["announcement"].as_str()?.is_empty() {
                format!("{actor} 清空了群公告")
            } else {
                format!("{actor} 更新了群公告")
            }
        }
        _ => return None,
    })
}

fn markdown(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines().map(str::trim) {
        if line.starts_with("\x60\x60\x60") {
            continue;
        }
        let mut rest = line.trim_start_matches(['#', '>']).trim_start();
        if let Some((marker, tail)) = rest.split_once(' ') {
            if matches!(marker, "-" | "+" | "*")
                || marker.trim_end_matches(['.', ')']).parse::<u32>().is_ok()
                    && marker.ends_with(['.', ')'])
            {
                rest = tail;
            }
        }
        while let Some((before, link)) = rest.split_once('[') {
            let Some((label, url)) = link.split_once("](") else {
                break;
            };
            let Some((_, after)) = url.split_once(')') else {
                break;
            };
            if let Some(prefix) = before.strip_suffix('!') {
                out.push_str(prefix);
            } else {
                out.push_str(before);
                out.push_str(label);
            }
            rest = after;
        }
        out.push_str(rest);
        out.push(' ');
    }
    out.replace(['*', '~', '\x60'], "").replace("__", "")
}

pub(crate) fn summary_text(b: &Value) -> String {
    let kind = string(&b["type"]);
    let (prefix, field) = match kind {
        "system_event" => return system_event(b).unwrap_or_else(|| "[系统消息]".into()),
        "text" | "markdown" => ("", "content"),
        "choice" => ("[选择]", "content"),
        "image" => ("[图片]", "caption"),
        "sticker" => return "[表情]".into(),
        "video" => ("[视频]", "caption"),
        "file" => ("[文件]", "name"),
        "voice" => ("[语音]", "transcript"),
        "link" => ("[链接]", "title"),
        "card" => ("[卡片]", "title"),
        "chart" => ("[图表]", "title"),
        "entity_card" => return "[名片]".into(),
        "forward_bundle" => {
            let Some(count) = b["item_count"].as_u64() else {
                return "[聊天记录]".into();
            };
            let first = b["items"][0]["summary"].as_str().unwrap_or("消息");
            return format!("[聊天记录] {count} 条 - {first}");
        }
        "revoked" => return "该消息已被撤回".into(),
        _ => return "[暂不支持的消息]".into(),
    };
    let raw = string(&b[field]);
    let value =
        if kind == "markdown" || b["content_type"] == "markdown" || b["caption_type"] == "markdown"
        {
            markdown(raw)
        } else {
            raw.to_owned()
        };
    format!("{prefix} {value}").trim().to_owned()
}

// 通知与会话预览共用协议标记解析；旧消息也可能使用 {{@...}}。
pub(crate) fn mention_at(raw: &str) -> Option<(&str, &str, &str)> {
    let (tail, end) = raw
        .strip_prefix("{(@")
        .map(|s| (s, ")}"))
        .or_else(|| raw.strip_prefix("{{@").map(|s| (s, "}}")))?;
    let j = tail
        .as_bytes()
        .windows(2)
        .take(44)
        .position(|b| b == end.as_bytes())?;
    let target = &tail[..j];
    let (ty, uid) = target.split_once('/').unwrap_or(("user", target));
    if !(ty == "user" && uid == "all")
        && (!matches!(ty, "user" | "app") || crate::uuid(uid).is_err())
    {
        return None;
    }
    Some((ty, uid, &tail[j + 2..]))
}

const SUMMARY_LIMIT: usize = 100;

fn single_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn summary_line(message: &Value) -> String {
    if message["revoked"] == true || !message["revoked_at"].is_null() {
        return "该消息已被撤回".into();
    }
    if matches!(message["body"]["type"].as_str(), Some("sticker" | "ui")) {
        let summary = string(&message["summary"]);
        if !summary.is_empty() {
            return single_line(summary);
        }
    }
    let raw = if message["body"].is_object() {
        summary_text(&message["body"])
    } else {
        // 旧版快照没有正文。保留真实文本，但不能把类型码作为文案。
        let old = string(&message["summary"]);
        let kind = string(&message["type"]);
        if !old.is_empty() && (old != kind || matches!(kind, "text" | "markdown")) {
            old.to_owned()
        } else {
            summary_text(message)
        }
    };
    single_line(&raw)
}

/// 从协议消息或会话末条消息生成单行摘要，不访问资料、数据库或网络。
pub fn format_message_summary(message: &Value) -> String {
    truncate_summary(&summary_line(message))
}

// 仅在读取会话预览时展开提及。原始正文、历史摘要和持久化快照不固化昵称。
pub(crate) fn conversation_summary(
    message: &Value,
    mut label: impl FnMut(&str, &str) -> String,
) -> String {
    let line = summary_line(message);
    // UI 摘要与表情名称都是纯文本，不能触发提及解析。
    if matches!(
        message["body"]["type"]
            .as_str()
            .or_else(|| message["type"].as_str()),
        Some("sticker" | "ui")
    ) || (!line.contains("{(@") && !line.contains("{{@"))
    {
        return truncate_summary(&line);
    }
    let mut rest = line.as_str();
    let mut out = String::new();
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        // 预览范围外的提及不需要查资料，也不应使列表订阅失效。
        if out.chars().take(SUMMARY_LIMIT).count() == SUMMARY_LIMIT {
            break;
        }
        if let Some((ty, uid, tail)) = mention_at(rest) {
            out.push('@');
            if uid == "all" {
                out.push_str("所有人");
            } else {
                out.push_str(&single_line(&label(ty, uid)));
            }
            rest = tail;
        } else {
            out.push('{');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    truncate_summary(&out)
}

fn truncate_summary(line: &str) -> String {
    let mut chars = line.chars();
    let mut result: String = chars.by_ref().take(SUMMARY_LIMIT).collect();
    if chars.next().is_some() {
        for start in ["{(@", "{{@"] {
            if let Some((head, tail)) = result.rsplit_once(start) {
                if !tail.contains('}') {
                    result.truncate(head.len());
                }
            }
        }
        result.push('…');
    }
    result
}

#[test]
fn literal_summaries_never_resolve_mentions() {
    let summary = "Literal {(@user/all)} {{@app/550e8400-e29b-41d4-a716-446655440000}}";
    for kind in ["ui", "sticker"] {
        for message in [
            json!({"body":{"type":kind},"summary":summary}),
            json!({"type":kind,"summary":summary}),
        ] {
            assert_eq!(
                conversation_summary(&message, |_, _| panic!("literal text resolved a profile")),
                summary
            );
        }
    }
}

#[test]
fn conversation_mentions_are_shortened_before_the_display_limit() {
    let token = "{(@user/550e8400-e29b-41d4-a716-446655440000)}";
    let body = json!({"type":"image", "caption":format!("{} {token} 继续", "字".repeat(89))});
    let msg = json!({"body":preview_body(&body)});
    assert_eq!(
        conversation_summary(&msg, |_, _| "小林".into()),
        format!("[图片] {} @小林 继…", "字".repeat(89))
    );
    let old = json!({"type":"text", "summary":"{(@user/all)} 普通文本 {(@app/invalid)}"});
    assert_eq!(
        conversation_summary(&old, |_, _| unreachable!()),
        "@所有人 普通文本 {(@app/invalid)}"
    );
    let revoked = json!({"revoked":true,"summary":token});
    assert_eq!(
        conversation_summary(&revoked, |_, _| unreachable!()),
        "该消息已被撤回"
    );
}

#[test]
fn formats_originals_and_snapshots_identically() {
    for (body, expected) in [
        (
            json!({"type":"system_event","event":"group_name_updated","actor":{"display_name":"张三"},"name":"技术部"}),
            "张三 修改群聊名称为 技术部",
        ),
        (
            json!({"type":"system_event","event":"unknown"}),
            "[系统消息]",
        ),
        (json!({"type":"file","name":"方案.pdf"}), "[文件] 方案.pdf"),
        (
            json!({"type":"sticker","sticker_id":"builtin:0002"}),
            "[表情]",
        ),
        (
            json!({"type":"image","caption":"**示例**","caption_type":"markdown"}),
            "[图片] 示例",
        ),
        (
            json!({"type":"markdown","content":"# 标题\n[链接](https://example.org)"}),
            "标题 链接",
        ),
        (
            json!({"type":"forward_bundle","item_count":2,"items":[{"summary":"第一条"}]}),
            "[聊天记录] 2 条 - 第一条",
        ),
        (json!({"type":"unknown"}), "[暂不支持的消息]"),
    ] {
        assert_eq!(format_message_summary(&json!({"body":body})), expected);
        assert_eq!(
            format_message_summary(&json!({"body":preview_body(&body)})),
            expected
        );
    }
    assert_eq!(
        format_message_summary(&json!({"type":"system_event","summary":"system_event"})),
        "[系统消息]"
    );
    assert_eq!(
        format_message_summary(&json!({"type":"text","summary":"system_event"})),
        "system_event"
    );
    assert_eq!(
        format_message_summary(&json!({"body":{"type":"text","content":"字".repeat(101)}})),
        format!("{}…", "字".repeat(100))
    );
}
