use super::*;
pub(super) const FIELDS: &str = "local_id,data,status,error,seq";
pub(super) fn record(row: &Value) -> Result {
    let mut msg = decode(row)?;
    // UI 摘要也是未知版本正文的完整回退；长度限制仅用于列表和通知预览。
    if msg["body"]["type"] != "ui"
        || msg["summary"].as_str().is_none_or(|s| s.trim().is_empty())
        || msg["revoked"] == true
        || !msg["revoked_at"].is_null()
    {
        msg["summary"] = json!(format_message_summary(&msg));
    }
    msg["localId"] = row["local_id"].clone();
    if row["status"] != 0 && msg["attachment"].is_object() {
        msg["attachmentRef"] = json!({"type":"pending","localId":row["local_id"]});
    } else if let Some(fid) = msg["body"]["file_id"].as_str() {
        msg["attachmentRef"] = json!({"type":"remote","fileId":fid});
    }
    msg["conversationId"] = msg["conversation_id"].clone();
    if msg["client_message_id"].is_string() {
        msg["clientMessageId"] = msg["client_message_id"].clone();
    }
    msg["sendStatus"] = json!(match row["status"].as_i64() {
        Some(0) => "sent",
        Some(1) => "pending",
        Some(2) => "retrying",
        _ => "failed",
    });
    if !row["error"].is_null() {
        msg["error"] = row["error"].clone()
    }
    Ok(msg)
}

#[test]
fn revoked_ui_records_do_not_preserve_the_server_fallback() {
    for marker in [
        json!({"revoked":true}),
        json!({"revoked_at":"2026-12-15T10:00:00Z"}),
    ] {
        let mut message = json!({"body":{"type":"ui","version":2},"summary":"私密回退"});
        message
            .as_object_mut()
            .unwrap()
            .extend(marker.as_object().unwrap().clone());
        let row = json!({"data":message.to_string(),"status":0,"local_id":1});
        assert_eq!(record(&row).unwrap()["summary"], "该消息已被撤回");
    }
}

pub(super) fn save_message(cid: &str, msg: &Value, now: i64, refresh: bool) -> Result {
    if id(msg, "conversation_id")? != cid || seq(&msg["seq"])? == 0 {
        return Err("bad_message".into());
    }
    if let Some(version) = msg.get("content_version") {
        if seq(version)? == 0 {
            return Err("bad_content_version".into());
        }
    }
    let key = id(msg, "id")?;
    let sender = &msg["sender"];
    let who = sender["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(uuid)
        .transpose()?
        .map(|v| blob(&v));
    let client_id = msg["client_message_id"].as_str().filter(|v| !v.is_empty());
    let revoked = !msg["revoked_at"].is_null();
    let mut data = msg.clone();
    if revoked {
        data.as_object_mut().unwrap().retain(|k, _| {
            !matches!(
                k.as_str(),
                "body" | "summary" | "editable_body" | "reply_to" | "reactions" | "choice"
            )
        });
    }
    // HTTP 回执、主动同步和 WS 回显都合并到同一 local_id。迟到的发送回执不能恢复已撤回正文。
    Ok(sql(
        include_str!("upsert.sql"),
        json!([
            blob(&key),
            blob(cid),
            msg["seq"],
            text(sender, "type")?,
            who,
            client_id,
            data.to_string(),
            revoked as i32,
            now,
            refresh as i32
        ]),
    ))
}
