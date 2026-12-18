use super::*;
impl Client {
    pub(crate) async fn cloud_search(&self, a: &Value) -> Result {
        only_fields(a, &["keyword", "conversationId", "senderId", "from", "to"])?;
        let keyword = a["keyword"].as_str().unwrap_or_default().trim();
        if !(2..=200).contains(&keyword.chars().count()) {
            return Err("invalid_keyword".into());
        }
        let cid = a
            .get("conversationId")
            .map(|_| id(a, "conversationId"))
            .transpose()?;
        let who = a.get("senderId").map(|_| id(a, "senderId")).transpose()?;
        let mut path = String::from("/search/messages?keyword=");
        runtime::push_encoded(&mut path, keyword);
        for (key, value) in [("conversation_id", &cid), ("sender_id", &who)] {
            if let Some(value) = value {
                path.push_str(&format!("&{key}={value}"))
            }
        }
        // 时间的滚动一年范围以服务器时钟为准，不使用设备时间截断。
        for key in ["from", "to"] {
            if let Some(value) = a.get(key) {
                let raw = value
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 64)
                    .ok_or("invalid_range")?;
                path.push_str(&format!("&{key}="));
                runtime::push_encoded(&mut path, raw);
            }
        }
        let mut data = self.history_get(&path).await?;
        let rows = data["items"].as_array_mut().ok_or("bad_response")?;
        if rows.len() > 10 {
            return Err("bad_response".into());
        }
        let mut seen = HashSet::new();
        for item in rows {
            let conversation = &item["conversation"];
            let message = &item["message"];
            let key = id(conversation, "id").map_err(|_| "bad_response")?;
            if message["conversation_id"] != key
                || cid.as_ref().is_some_and(|scope| scope != &key)
                || who.as_ref().is_some_and(|v| message["sender"]["id"] != *v)
                || !matches!(
                    conversation["type"].as_str(),
                    Some("direct" | "group" | "app" | "topic")
                )
                || !conversation["name"].is_string()
                || !conversation["avatar"].is_string()
                || !sender(&message["sender"])
                || !message["summary"].is_string()
                || !message["sender_name"].is_string()
                || !message["created_at"].is_string()
                || !message["revoked_at"].is_null()
                || message["body"]["type"] == "revoked"
                || !message["body"].is_object()
                || message["seq"].as_i64() <= Some(0)
                || !seen.insert(id(message, "id").map_err(|_| "bad_response")?)
            {
                return Err("bad_response".into());
            }
            self.check_visible(&key, seq(&message["seq"])?)?;
            item["message"]["summary"] = json!(format_message_summary(message));
        }
        let mut result = json!({});
        result["items"] = data["items"].take();
        Ok(result)
    }
    pub(crate) async fn cloud_attachments(&self, a: &Value) -> Result {
        only_fields(a, &["conversationId", "limit", "cursor"])?;
        let cid = id(a, "conversationId")?;
        let limit = page_limit(a)?;
        let previous = cursor(&a["cursor"])?;
        let mut path = format!("/conversations/{cid}/attachments?limit={limit}");
        let mut before = i64::MAX;
        if let Some(s) = previous {
            before = s
                .parse::<i64>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or("invalid_cursor")?;
            path.push_str("&cursor=");
            path.push_str(s);
        }
        let data = self.history_get(&path).await?;
        let mut seen = HashSet::new();
        for item in array(&data["attachments"])? {
            let pos = item["seq"].as_i64().ok_or("bad_response")?;
            if pos <= 0
                || pos >= before
                || id(item, "file_id").is_err()
                || !seen.insert(id(item, "message_id").map_err(|_| "bad_response")?)
                || !item["name"].is_string()
                || !item["created_at"].is_string()
                || !item["size_bytes"].is_u64()
            {
                return Err("bad_response".into());
            }
            self.check_visible(&cid, pos)?;
            before = pos;
        }
        if !data["next_cursor"].is_null()
            && data["next_cursor"]
                .as_str()
                .and_then(|s| s.parse::<i64>().ok())
                != Some(before)
        {
            return Err("bad_response".into());
        }
        page(data, "attachments", limit, previous)
    }
}
